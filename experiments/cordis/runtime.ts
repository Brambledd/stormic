import { Context, type Fiber } from '@deepseek-ai/cordis';
import type { PluginTask } from '../../src/core/plugin-task.ts';
import { defaultProvider, present, type Counts, type Middleware, type Provider, type View } from './comparison.ts';

export { Context };

// Cordis scopes route services. Only trusted, in-process fixtures run here.
type Services = { comparisonBadge: Middleware, comparisonOverride: Provider };
type Mask = keyof Services;

export function openScope(parent: Context, path: string) {
  return mount(parent.isolate('comparisonBase'), path);
}

async function mount(parent: Context, path: string, ancestor?: Scope, mask: readonly Mask[] = []) {
  const controller = new AbortController();
  // A child fiber by itself would register services into its siblings' namespace.
  const local = parent.isolate('comparisonOverride').isolate('comparisonBadge').isolate('sharedCounter');
  const fiber = await local.plugin(ctx => {
    ctx.effect(() => () => controller.abort());
  });
  return new Scope(fiber, path, controller.signal, ancestor, mask);
}

class Scope {
  readonly ctx: Context;
  readonly path: string;
  readonly signal: AbortSignal;
  readonly dispose: Fiber['dispose'];
  private readonly ancestor: Scope | undefined;
  private readonly mask: readonly Mask[];
  private override?: Fiber;
  private badge?: Fiber;

  constructor(fiber: Fiber, path: string, signal: AbortSignal, ancestor: Scope | undefined, mask: readonly Mask[]) {
    this.ctx = fiber.ctx;
    this.path = path;
    this.signal = signal;
    this.dispose = fiber.dispose;
    this.ancestor = ancestor;
    this.mask = [...mask];
  }

  child(name: string, mask: readonly Mask[] = []): Promise<Scope> {
    return mount(this.ctx, this.path + '/' + encodeURIComponent(name), this, mask);
  }

  async useDefault(provider: Provider) {
    if (this.ancestor) throw new Error('default provider belongs to the root scope');
    if (this.ctx.get('comparisonBase')) throw new Error('default already registered');
    return this.ctx.plugin(ctx => { ctx.provide('comparisonBase', provider); });
  }

  async useBadge(middleware: Middleware) {
    // A pending dependency has no visible service yet, but still owns the slot.
    if (this.badge?.uid != null) throw new Error('badge already registered');
    const registration = this.ctx.inject(['comparisonBase'], ctx => { ctx.provide('comparisonBadge', middleware); });
    this.badge = registration;
    return registration;
  }

  async replace(candidates: readonly Provider[], choice?: string) {
    const matches = choice === undefined ? candidates : candidates.filter(item => item.id === choice);
    if (matches.length > 1 || (choice !== undefined && !matches.length)) {
      throw new Error('provider conflict: ' + candidates.map(item => item.id).join(', '));
    }
    const selected = matches[0];
    await this.override?.dispose();
    this.override = selected && await this.ctx.plugin(ctx => { ctx.provide('comparisonOverride', selected); });
  }

  // Keep child registrations local, but follow a parent's live replacements.
  private resolve<K extends Mask>(key: K): Services[K] | undefined {
    return this.ctx.get(key) ?? (this.mask.includes(key) ? undefined : this.ancestor?.resolve(key));
  }

  async present(counts: Counts, request: { signal?: AbortSignal, task?: PluginTask } = {}) {
    const base: Provider | undefined = this.ctx.get('comparisonBase');
    const badge = this.resolve('comparisonBadge');
    const signal = request.signal ? AbortSignal.any([this.signal, request.signal]) : this.signal;
    const options = { scope: this.path, signal, task: request.task };
    if (!base) {
      const { view, trace } = await present(counts, defaultProvider, [], options);
      return { view, trace: { ...trace, reason: trace.reason ?? 'missing-provider' } };
    }
    const override = this.resolve('comparisonOverride');
    return present(counts, override ?? base, badge ? [badge] : [], options);
  }
}

// One visible panel. Switching rooms invalidates its previous request, not the room.
export function createPreview(publish: (view: View) => void) {
  let active: AbortController | undefined;
  return async (room: Scope, counts: Counts) => {
    active?.abort();
    const request = new AbortController();
    active = request;
    const { view, trace } = await room.present(counts, request);
    if (!request.signal.aborted && !room.signal.aborted) publish(view);
    return trace;
  };
}

// Unregistering a service alone cannot invalidate references already handed out.
export async function grantCounter(scopes: readonly Scope[]) {
  let value = 0;
  const grant = new AbortController();
  const providers: Fiber[] = [];
  async function revoke() {
    grant.abort();
    await Promise.all(providers.map(fiber => fiber.dispose()));
  }
  try {
    for (const scope of scopes) {
      const registration = scope.ctx.plugin(ctx => {
        ctx.provide('sharedCounter', {
          next() {
            if (grant.signal.aborted || scope.signal.aborted) throw new Error('revoked');
            return ++value;
          },
        });
      });
      // Registration precedes activation. A rejected activation still owns a fiber.
      providers.push(registration);
      await registration;
    }
    return { revoke };
  } catch (error) {
    await revoke();
    throw error;
  }
}
