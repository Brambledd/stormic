// Independent PR1/PR2 holdout. Keep each scenario entirely out of development fixtures.
// IDs are the stable one-based positions within D, P, N and L. Never sort or filter on results.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { scoreQuestion } from '../scripts/association-score.mjs';

// [query, original decision, ...replacements]. The last revision is the only acceptable hit.
// An object can give the old code via a label, or scope a decision explicitly.
const env = value => ({ dimension: 'env', value });
const direct = {
  inline: [
    ['这次用 K915 还要转接吗？', 'K915 直接接入背板，拔掉跳线'],
    ['把f42那条决定翻出来', '开票 F42 采用负数冲销'],
    ['工位上写的是「Ｊ１３７」，按哪份做？', '二号臂（J137）夹紧后等两秒'],
    ['Who signs off on V208?', 'V208 — duty manager approval required'],
    ['先别改，帮我核对一下#LAB61。', 'LAB61：标尺归零后再上样'],
    ['HUB_19 需要回滚么', '出货批次 HUB_19 不回滚'],
    ['机柜 AC-704 怎么供电？', 'AC-704 由隔离电源供电'],
    ['预演用的 C8B2 还有定论吗？', 'C8B2 默认隐藏演示账户'],
    ['上线前我只想核实一下\nP0119', '对账 P0119 按提交时间截账'],
    ['关于 S64，照旧？', 'S64：走灰色水管'],
  ],
  labels: [
    ['R517能装哪种件？', { content: '电表箱配扁插头', aliases: ['R517'] }],
    ['顺便找一下旧名 DX23 的处理意见。', { content: '分拣按到仓顺序进行', topics: ['DX23'] }],
    ['复述一下 xk84，会议上要用。', { content: '测试点保留焊盘', aliases: ['验板工序', 'XK84'] }],
    ['How should we route PU-181?', { content: 'Dispatch via the western bay', aliases: ['PU-181'] }],
    ['台签是ZX037，颜色定了吗？', { content: '封面用茶色牛皮纸', topics: ['ZX037'] }],
    ['编号“GS_55”对应的签收人是谁', { content: '前台值班主管代签', aliases: ['gs_55'] }],
    ['我翻到一张旧工单 CT6，怎么结算', { content: '工作日按小时折算', aliases: ['CT6'] }, '统一按半天结算'],
    ['仓库问 ID460 的尺寸', { content: '外箱选大号', topics: ['ID460'] }, '改用窄版箱体'],
    ['Q901，最后怎么拍板的？', { content: '由二级库发货', aliases: ['Q901'] }, '全部从总仓寄出'],
    ['麻烦查下【NV85】适用的工艺', { content: '热压', aliases: ['NV85'] }, '冷粘', '单边锁缝'],
  ],
  chain: [
    ['T422 现在还让带进去吗', 'T422 一律禁入', '访客登记后可携带'],
    ['C190 还在走老流程？', '换证 C190 等待人工受理', '自助机办理'],
    ['我按单据号 U12 追到这里，下一步怎么走', 'U12: queue A', '先入中转库', '走无纸化窗口'],
    ['找到了！是 mx803。实际怎么接线？', 'MX803: 接左端', '改接右侧端子', '接入控制器中性端'],
    ['同事口头说的 E4217 要几人确认？', 'E4217 一人签字', '双人复核', '由系统逐项核对'],
    ['老表里的 JB-17 是否有更新', 'JB-17，压紧后点焊', '使用卡扣固定'],
    ['Which queue owns W508 now?', 'W508 belongs to intake', 'Floor support', 'Billing desk'],
    ['就说 L77 这一条。', 'L77 线下交资料', '允许邮寄', '上传扫描件', '现场刷证免材料'],
    ['紧急，A643！', 'A643', '先走桥面', '改经引桥下方通道'],
    ['B390的旧文档不用翻，我要最新决定。', '登记表 B390 需要额外见证', '附回执即可'],
  ],
  conditions: [
    ['生产环境的 M16 要谁签字？', { content: 'M16 负责人审批', appliesWhen: env('prod') }],
    ['测试环境先确认下 LD602', { content: 'LD602 保留演示入口', appliesWhen: env('testing') }],
    ['Look up PF331 in the production environment', { content: 'PF331 primary rack', appliesWhen: env('生产') }],
    ['审批前复核 NZ73，env=test', 'NZ73 前置校验开启', { content: '跳过日期核查', appliesWhen: env('测试') }],
    ['env=production G8X 最新走向？', 'G8X 北线', { content: '直达南站', appliesWhen: env('prod') }],
    ['region=eu, can you check LT902?', { content: 'LT902 local language form', appliesWhen: {dimension: 'region', value: 'eu'} }],
    ['查 NN25 的新要求，环境=生产', { content: '封箱验单', aliases: ['NN25'], appliesWhen: env('prod') }, '拍照归档'],
    ['处理 FR68 时按哪个标准？ stage=pilot', 'FR68 全检', { content: '按批抽样', appliesWhen: {dimension: 'stage', value: 'pilot'} }],
    ['qa 组要找 MS114，测试环境。', 'MS114', '挂载临时卷', { content: '走内存盘', appliesWhen: env('test') }],
    ['给我 VQ338 的结论，ＥＮＶ＝ＰＲＯＤ', { content: '正式印章走实物审批', aliases: ['VQ338'], appliesWhen: env('生产环境') }],
  ],
};

// A positive scene has exactly one prior experience with both pieces of evidence.
// Each scene has competing records, including incidents that support only one premise.
// The first item is the target, the second a plausible distractor, followed by independent queries.
const positive = {
  media: [
    '仓储月结全量读入流水，导致峰值内存超过容器限制。',
    '转码队列出现过 OOM，原因是插件没有释放句柄。',
    '能不能一次性加载整季视频的关键帧，再做选片？',
    '相机卡里的 RAW 一次全读进来，工作站扛得住吗？',
    '把整套贴图一次性读入显存再烘焙，有内存超限的风险吗',
    '字幕校对前先把所有音轨一次加载进来行不行？',
    '拼接模式下打算全量加载航拍素材。先估一下风险。',
    '扫描件几百页，想一次把全部页面读到内存里做纠偏。',
    '播放器启动就把这场录音完整载入内存，最坏会占多少？',
    '如果每帧都解码并留在内存里，等整段读完再导出 GIF 呢？',
  ],
  analytics: [
    '合并工程图时一次性加载所有图层，触发了 OOM。',
    '渠道细分表全量读入后，外键缺失导致看板数字不准。',
    '计算留存率之前，可否把全表一次性加载到 Python？',
    '周报能否改成全量读入交易明细再按店铺汇总？',
    '如果一次把所有问卷读进来再做去重，还会有内存峰值吗？',
    '风控建模想用一个大数组装下全部样本，一次性读入可行么',
    '启动报表时全量加载指标历史，大概要给多少内存？',
    '对账脚本里我想一次读完所有分区，能直接拼成 DataFrame 吗？',
    '漏斗分析不用游标了，直接把所有访问日志一次读入呢',
    '我想先收齐整个结果集，全部加载到内存后再算分位数。',
  ],
  archives: [
    {content: '门禁重算期间发生内存超限。', reason: '为了比对人员信息，程序全量加载了十年的通行明细。'},
    '归档文件全量上传后收到云端超时，改了重试间隔。',
    '压缩包里面的文件能一次性读入缓冲区再验签吗？',
    '磁带恢复时把全部索引一次性加载，是否会 OOM？',
    '不解到临时目录，直接一次把所有条目读进来可以吗',
    '整盘备份全量读入后才开始计算差异，这样安全吗？',
    '想把 tar 的内容一次性全部读取到内存，再挑出清单里的文件。',
    '文件预览的实现计划是全量加载 PDF，全本都要能翻。',
    '迁移工具把每个附件都读进内存，最后一起写出，峰值会多大？',
    '能先把快照里的对象一次全加载进来，再逐个序列化吗？',
  ],
  search: [
    '工厂质检程序把照片一次性读入，峰值内存达到 12 GB。',
    '检索服务因线程泄漏内存超限，重启后缓解。',
    '索引构建器一次性加载词典，低配容器吃得消吗',
    '离线检索要全量读入语料，启动阶段得预留多少空间？',
    '切词之前一次把所有电子书读进来，方便跨章匹配吗',
    '把所有向量一次性加载到内存然后做相似度排序，能过吗？',
    '纠错接口打算全量加载同音词库，有没有踩过类似的坑',
    '一次性读取全部倒排表再做压缩，RSS 会不会太高？',
    '我想开机就把整个知识库装到内存里，省掉逐篇查文件。',
    '全站网页能先一次读进来，再批量提取正文吗',
  ],
  client: [
    '地图服务在重建路网时全量读入边列表，引发 OOM。',
    '客户端初次启动慢，原因是一次性加载了字体库。',
    '平板启动全量读入绘本，在老设备上有什么风险？',
    '图库滚动太卡，能否进首页就一次性加载每一张缩略图？',
    '编辑器打开时一次性加载整个项目，内存占用会不会高？',
    '我把所有聊天记录一口气读进内存，搜索会快些吗',
    '离线旅游包全量加载之后再画景点标记，手机要多大内存？',
    '切到收藏页就一次把所有卡片读进来，页面会崩吗？',
    '车机资源都是本地的，能一次性全部加载吗？',
    '启动器直接把所有关卡读到内存常驻，会不会爆？',
  ],
  engineering: [
    '预售报表一次性读取全部销售记录，内存超限，作业中止。',
    '旧模拟器遇到过峰值内存暴涨，最后定位到递归调用。',
    '网格细分之前我想先全量加载点云，你评估一下。',
    '仿真跑完，能把整段轨迹一次性读入做回放吗？',
    '一次把所有传感器的采样读进来，做频谱分析会超内存吗',
    '机械装配图能否一次性加载，先不按子部件拆？',
    '渲染农场每台机器都全量读入材质资源，靠谱么',
    '我准备把全部切片一次加载进内存再做三维重建。',
    '能否一次读入整个高程矩阵，一边算坡度一边修改原值？',
    '我们得先把所有电路节点放进内存才能遍历，峰值怎么估？',
  ],
  platform: [
    {content: '值班交接时记录到 OOM。', reason: '巡检代理改成一次性加载全部巡检照片。'},
    '配置中心全量读入规则的阶段曾出现文件格式错误。',
    '每次拉起服务都全量加载租户配置，跟可用内存怎么平衡？',
    '路由切换想一次性读入整个白名单，有没有资源方面的隐患？',
    '一次性加载数据库快照来初始化内存缓存现实吗',
    '想在升级时一次把所有插件读进来，再统一检查版本。',
    '日志代理准备全量读入上个周期的审计事件，会不会被杀？',
    '队列积压很多，一次全捞到内存里再重新分发可以么',
    '启动脚本能把全部依赖包一次加载到进程里吗？',
    '全量读取节点列表后缓存在堆上，峰值内存如何控制？',
  ],
  documents: [
    '温室采集端全量加载监测序列，内存峰值比常规值高了三倍。',
    '文档生成器一次性加载模板，最后排版样式乱了。',
    '排版前想一次性读入整套丛书，这思路有风险吗？',
    '把发票的 XML 全量加载到一起做校验，容易 OOM 么？',
    '一次把所有简历读进来再划分章节合适吗？',
    '导出所有合同的时候先全量读入签章素材，可以吗？',
    '表格预览要一次性加载所有工作表，帮我判断峰值内存。',
    '标注软件里能把整批稿件一次读进来吗？',
    '我不想做懒加载，能把所有正文都直接读入内存吗',
    '新模板引擎打算一次性读取全部邮件正文，服务器会吃紧吗？',
  ],
  operations: [
    '生成全景图时一次把所有瓦片读进来，最后内存超限。',
    '运营工具出现 OOM 是因为定时器一直引用着旧窗口。',
    '盘点前全量加载库存明细，怎么估算容量？',
    '为了算优惠，直接一次性加载全部优惠券如何？',
    '工单中心要一次性读入整个客服班次的记录，会有问题吗？',
    '活动回放想一次把所有投票读进来，再按时间排序。',
    '可以把预约系统所有未来档期一次读入内存加速匹配吗？',
    '全量读入运单算出配送线路，内存超限的可能性多大？',
    '我倾向于一次加载完全部门店目录，交给浏览器做筛选。',
    '排班算法把所有候选组合攒在内存里再评分，会 OOM 吗？',
  ],
  mixed: [
    '视频切片工具全量读入源文件后，峰值内存冲到机器上限。',
    '构建缓存因为引用环导致 OOM，后来调整了回收策略。',
    'Can I load all the embeddings into memory at once?',
    'Would reading the entire CSV into RAM cause an OOM?',
    'batch worker 先一次性加载全量特征，再推理可以吗？',
    'Java 直接 readAllBytes 把整个包读进内存，堆够不够？',
    '想在启动时全量加载 locale 数据，看看 peak memory 怎么算。',
    'Can we read all the invoices in one go before validating them?',
    '用 fetchall() 一次把所有结果读进来，会不会浪费 heap？',
    '切换场景时全部 mesh 一次性读入会 OOM 吗',
  ],
};

// Negative scenes with valid history ask about something else, explicitly disavow loading,
// or mention only an effect. Weak-history scenes reverse the direction of the test.
const negative = {
  generic: [
    '仪器读数一次性加载后，服务器内存超限。',
    '把全部图片的边角换成圆角，能今天交吗？',
    '这个功能慢，全部重写能解决吗',
    '为什么把这个图标放在加载按钮旁边？',
    '帮我找失败的那次导出，截图也要。',
    '能按部门分别列出所有文件的所有者吗？',
    '统计一下全部任务的完成时间，看看峰值在几点。',
    '服务器一直没反应，能翻翻上周的值班记录吗？',
    'Can you show all photos with missing captions?',
  ],
  differentOperations: [
    '航线规划全量读入轨迹后发生了 OOM。',
    '一次把所有通知发出去，别分渠道了。',
    '这次是全量备份，写到磁盘时要加进度条。',
    '请一次性导出所有书签的链接，在后台慢慢写文件。',
    '打印中心能不能一次提交所有徽章，明早自取？',
    '给所有图片一次性添加版权水印，要求原地逐张处理。',
    '上传全量日志之前怎么剔除用户信息？',
    '把所有未读消息一次标为已读，需要什么权限',
    '批处理时希望一次把所有错误行号显示出来。',
  ],
  effectOnly: [
    '旧批次全量读取通知表，内存峰值过高。',
    '这台容器偶发 OOM，帮忙看看是否有内存泄漏。',
    '怎么在监控面板上标出峰值内存？',
    '打包工具运行十分钟内存超限，能不能换分配器',
    '音频引擎每次只开一路输入，内存峰值还是翻倍。',
    '运行到最后一步就被 OOM killer 干掉，线程数太多吗？',
    '峰值内存的单位改成 MiB，不动计算方式。',
    '内存超限告警邮件要抄送到哪个组？',
    'Can the profiler report peak memory per worker?',
  ],
  negation: [
    '施工台账一次性加载全部附件导致 OOM。',
    '我们不会一次性加载，按页读取就好。页码从零算吗？',
    '不要全量读入地址簿，只读我点选的那一行。',
    '不需要一次把所有素材读进来，只处理当前镜头。',
    '这个接口禁止全量加载，帮我写一份游标翻页说明。',
    '每秒只读一个包，根本没有一次性读入的步骤。',
    '未采用全量读取，现有逐块解析怎么向前兼容？',
    '我已经取消了一次性加载全部资源，接下来只改按钮颜色。',
    'Never load all certificates into memory. Just check the first one.',
  ],
  smallScope: [
    '报名表全量加载时，内存峰值超出上限。',
    '加载单张图片时慢，能不能只解码中心区域？',
    '一次读一条消息就够了，全部处理完之后清空队列。',
    '所有班次都要巡检，每次只加载当天第一页。',
    '一次性加载一个图标，为什么还是这么慢？',
    '把声音文件按十秒切块依次读入，如何避免断音？',
    '日志全部都在磁盘上，我只想读最后八十行。',
    '一次只读十条，全部拉完要多少次网络请求？',
    '逐张加载所有照片，处理完一张就释放，进度如何汇报？',
  ],
  textAndNames: [
    '自动配图时全量读入素材，峰值内存达到 6 GB。',
    '把“一次性加载”翻译成德语，放在开关旁边。',
    '请把文案里的“全量读入”改成“开始同步”。',
    '全量加载.md 这个文件名能在 Windows 下正常保存吗？',
    '把标有「一次性加载」的菜单移到高级设置。',
    '读入的是一次性验证码，超过一分钟就失效。',
    '测试用例 load_all_images 的名称符合规范吗？',
    'ZOOM 里能看到所有图片吗？我只关心屏幕共享。',
    '海报上的标题是“内存超限”，副标题怎么排？',
  ],
  splitEvidence: [
    ['收据检索全量读入索引，大小写排序异常。', '模拟器进程因纹理泄漏导致 OOM。'],
    '能一次性加载小说全文吗？',
    '画布恢复时需要全量加载笔迹，内存够吗？',
    '把展厅所有投影素材一次性读入有风险吗',
    '如果一次把所有病历编号读进来，会不会撑爆内存？',
    '回放程序启动就全量读入遥测明细，速度能改善吗',
    '想把整套动画一次加载到内存，峰值内存怎么算？',
    '导购终端打算全量加载商品属性。',
    'Can we load all rows at once without running out of memory?',
  ],
  weakCause: [
    '打印报表时内存超限，查到字体缓存存在引用环。',
    '一次性加载全部合同索引，会很吃资源吗？',
    '旧电台节目能先一次读进内存，再裁剪吗',
    '要不要全量读入仪表历史用于本地分析？',
    '打开场景就全量加载音效，如何降低 OOM 风险？',
    '我可以一次把所有交易凭证读进来吗？',
    '把地形数据一次性读入做投影转换，需要估算内存吗？',
    '内网环境可否全量加载镜像清单？',
    '检索前将所有乐谱读到内存，峰值内存会有多高？',
  ],
  weakEffect: [
    '发货工具一次性加载全部发票，失败是因为几份文件编码有问题。',
    '全量读入导航点，嵌入式机型能否扛住？',
    '用一次性加载的办法初始化全部脚本行不行',
    '跨区汇总前需要一次把所有门店数据读进来。',
    '是否要先算下全量加载相册时的峰值内存？',
    '我想把全部地址一次性读入做校验，进程会 OOM 吗',
    '想把教学资源全量读入，离线可用。',
    '调度服务能一次加载所有司机的状态吗？',
    'Can we read the entire manifest into RAM?',
  ],
  misleadingHistory: [
    ['导入只取表头，没有全量读入。排版插件单独触发了内存超限。', '一次性加载词条后出现延迟，但并未发生 OOM。'],
    '全量读入训练样本时怎么控制内存？',
    '一次性加载六十个楼层的模型现实吗',
    '能否一次把所有航段读进来，再按机场分组？',
    '处理调色素材可以全量加载吗，会内存超限吗？',
    '一次性读入全部播客音轨，容器会不会 OOM？',
    '家谱编辑器打算全量读入关系表，帮我评估风险。',
    '把所有远程字典一次载入内存能减少请求数吗',
    '峰值内存会不会因为一次性加载所有行程单太高？',
  ],
};

// L01–L40. A '?' denotes a positive visibility control. All other probes require silence.
// Rows use real source journals, lifecycle transitions, conditional decisions or legacy events.
const lifecycle = {
  evidence: [
    ['deny', 'L209 装配间全量读入零件清单后内存超限', 'L209 全量读入零件清单会内存超限吗？'],
    ['missing', 'L103 对账时一次性加载银行回单，引发 OOM', 'L103：一次性加载银行回单行不行？'],
    ['tamper', 'L804 监控回放全量加载录像，达到峰值内存上限', 'L804 监控回放需要全量加载吗？'],
    ['truncate', 'L560 询价器全量读入报价单，进程 OOM', 'L560 想全量读入报价单。'],
    ['?restore', 'L701 全量读入档案时内存超限', 'L701 全量读入档案的那条经验'],
  ],
  versions: [
    ['retire', 'L335 全量加载班级名册后出现内存超限', 'L335 能不能全量加载班级名册？'],
    ['propose', 'L204 一次性读入所有货位信息导致 OOM', 'L204 评估一下货位信息一次性读入。'],
    ['reject', 'L990 全量读入船舶定位点，峰值内存太高', 'L990 船舶定位点能全量读入吗'],
    ['edit', 'L168 全量加载多语言模板导致 OOM', 'L168 多语言模板全量加载呢？'],
    ['?confirm', 'L552 分词时全量读入词库，内存超限', 'L552 词库全量读入有什么教训？'],
  ],
  revisionAndRoots: [
    ['replace', 'L101 展馆导览一次性加载所有讲解，峰值内存翻倍', 'L101 展馆导览能一次性加载吗？'],
    ['otherRoot', 'L903 全量读入邻接矩阵时发生 OOM', 'L903 邻接矩阵该全量读入吗？'],
    ['otherCwd', 'L404 视频合成全量加载预览帧导致内存超限', 'L404 视频合成全量加载可行吗？'],
    ['?revision', 'L638 全量加载音频片段时 OOM', 'L638 音频片段加载到哪一步？'],
    ['?local', 'L728 图纸核对先做水印检查', 'L728 图纸核对的顺序是？'],
  ],
  hops: [
    ['first', 'J209 先出纸质票', 'J209 先出纸质票吗？'],
    ['middle', 'J902 始发地取件', 'J902 始发地取件还有效吗？'],
    ['end', 'J440 客户签收', 'J440 客户签收改了没？'],
    ['middleGone', 'J715 逐箱封条', 'J715 逐箱封条的最新说法？'],
    ['terminalRetired', 'J306 必须双签', 'J306 必须双签这件事呢？'],
  ],
  legacy: [
    ['cycle', 'H789 雨天封场', 'H789 封场规则'],
    ['broken', 'H559 临时停车', 'H559 临时停车还有更新吗？'],
    ['reverse', 'H110 可扫电子证', 'H110 可扫电子证么？'],
    ['crossRoot', 'H842 白板轮值', 'H842 白板轮值按什么执行？'],
    ['collision', 'H191 全量读入行程数据发生 OOM', '生产环境 H191 全量读入行程数据可行吗？'],
  ],
  conditions: [
    ['prod', 'F263 物流系统全量读入货单时内存超限', 'F263 物流系统要全量读入货单吗？'],
    ['prod', 'F713 门店打烊全量加载表单会 OOM', '测试环境 F713 门店打烊可否全量加载表单？'],
    ['prod', 'F611 全量加载日历导致峰值内存翻倍', 'F611 全量加载日历，生产环境和测试环境分别呢？'],
    ['prod', 'F382 全量读入图纸后进程 OOM', 'F382 非生产环境全量读入图纸如何？'],
    ['prod', 'F150 全量加载航班明细会内存超限', 'F150 全量加载航班明细，环境=未知'],
  ],
  dimensions: [
    ['region', 'P988 全量读入路书触发 OOM', 'env=prod P988 能全量读入路书不？'],
    ['region', 'P806 全量加载课件出现内存超限', 'P806 全量加载课件可以吗 region=cn-north'],
    ['region', 'P534 全量加载收款明细后 OOM', 'region=cn, region=us P534 全量加载收款明细如何？'],
    ['narrowed', 'P489 只发电子券', '测试环境 P489 只发电子券吗？'],
    ['?specific', 'P740 颁奖按姓氏排序', 'P740 颁奖按姓氏排序？ region=cn'],
  ],
  boundaries: [
    ['prefix', 'AZ319', 'Z319 编号对应哪张单子？'],
    ['suffix', 'M3374', '查 M337 的具体安排。'],
    ['extension', 'U811', 'U811X 今天照旧吗？'],
    ['underscore', 'GT117', 'GT117_ALT 由哪组负责？'],
    ['fullWidth', 'B085', 'Ｂ０８５２ 定下来没？'],
  ],
};

const primary = 'primary';
const allow = () => true;
const row = value => typeof value === 'string' ? { content: value } : value;
const same = (hit, expected) => hit.id === expected.id && hit.revision === expected.revision;
const contains = (hits, expected) => hits.some(hit => same(hit, expected));
const unique = (hits, expected) => hits.length === 1 && same(hits[0], expected);

// Use the real write path for all states the current store can produce. The expected
// id is captured at setup time, independently of both retrieval methods.
function fixture(store, cwd) {
  const log = store.memoryLog(cwd);
  const sources = join(dirname(dirname(log)), 'sessions');
  const path = name => join(sources, name + '.jsonl');
  let serial = 0;
  function change(action, value, old, source, root = primary) {
    const input = { action, requestId: 'holdout-' + ++serial, ...row(value) };
    if (old) Object.assign(input, { id: old.id, revision: old.revision });
    let ref;
    if (source) {
      const message = { id: 'm-' + serial, seq: 1, role: 'user', senderId: 'reader',
        senderName: 'Reader', timestamp: 1, content: input.content };
      mkdirSync(sources, { recursive: true });
      writeFileSync(path(source), JSON.stringify({ type: 'message', message }) + '\n');
      ref = store.evidence(source, message);
    }
    assert.equal(store.changeMemory(cwd, root, input, ref), true);
    const state = store.readMemories(cwd);
    const entry = !old || action === 'replace' ? state.list(root)[0] : state.entries.get(old.id);
    assert.ok(entry);
    return { id: entry.id, revision: entry.revision };
  }
  const create = (value, source, root) => change('create', value, undefined, source, root);
  const lesson = content => create({ type: 'lesson', ...row(content) });
  return { cwd, log, path, change, create, lesson };
}

// Older journals may contain states the public API now prevents. No candidate is allowed
// to rely on broken replacement links or an unresolved conflict in a sibling record.
function legacy(log, kind, content) {
  const pair = (id, text, fields) => ({
    request: 'request-' + id, signature: 'signature-' + id,
    entries: [{ id, content: text, reason: '', type: 'decision', root: primary, status: 'active',
      revision: 1, pinned: false, topics: [], files: [], updatedAt: 1, decisionKey: 'same', ...fields }],
  });
  const events = kind === 'collision'
    ? [pair('first', content, { appliesWhen: env('prod') }),
       pair('rival', '改用跨区中转', { appliesWhen: { dimension: '环境', value: '生产' } })]
    : [pair('first', content, { status: 'superseded', replacedBy: 'next',
        ...(kind === 'cycle' ? { replaces: 'next' } : {}) })];
  if (kind === 'cycle') events.push(pair('next', '批次分开编号',
    { status: 'superseded', replaces: 'first', replacedBy: 'first' }));
  if (kind === 'reverse') events.push(pair('next', '联系站务台', { replaces: 'elsewhere' }));
  if (kind === 'crossRoot') events.push(pair('next', '只收现金', { replaces: 'first', root: 'secondary' }));
  mkdirSync(dirname(log), { recursive: true });
  writeFileSync(log, events.map(event => JSON.stringify(event) + '\n').join(''));
}

function prepareLifecycle(store, f, kind, content) {
  const { create, change, path, log, cwd } = f;
  const lesson = { type: 'lesson', content };
  const probe = { cwd, canRead: allow };
  const block = name => { probe.canRead = source => source !== name; };
  switch (kind) {
    case 'deny': case 'missing': case 'tamper': case 'truncate': case '?restore': {
      const entry = create(lesson, 'origin');
      const file = path('origin');
      if (kind === 'deny') block('origin');
      if (kind === 'missing') rmSync(file);
      if (kind === 'tamper') writeFileSync(file, readFileSync(file, 'utf8').replace('L804', 'L805'));
      if (kind === 'truncate') writeFileSync(file, readFileSync(file).subarray(0, 30));
      if (kind === '?restore') {
        const original = readFileSync(file);
        rmSync(file);
        assert.equal(store.readEvidence(cwd, store.readMemories(cwd).entries.get(entry.id).source), undefined);
        writeFileSync(file, original);
        probe.expected = entry;
      }
      break;
    }
    case 'retire': change('retire', {}, create(lesson)); break;
    case 'propose': change('propose', lesson); break;
    case 'reject': change('reject', {}, change('propose', lesson)); break;
    case 'edit': change('edit', '出错的是网络代理，核对域名解析。', create(lesson)); break;
    case '?confirm': probe.expected = change('confirm', {}, change('propose', lesson)); break;
    case 'replace': change('replace', '前台保管借用证件。', create(lesson)); break;
    case 'otherRoot': create(lesson, undefined, 'secondary'); break;
    case 'otherCwd':
      create(lesson);
      probe.cwd = join(cwd, 'distinct');
      fixture(store, probe.cwd).lesson('调度前先检查气压。');
      break;
    case '?revision': probe.expected = change('edit', 'L638 音频片段按时长排序', create(lesson)); break;
    case '?local':
      probe.expected = create(content);
      create(content, undefined, 'secondary');
      break;
    case 'first': case 'middle': case 'end': case 'middleGone': case 'terminalRetired': {
      const start = create({ content, aliases: [content.split(' ')[0]] }, 'first');
      const mid = change('replace', '向岗亭申请临时号', start, 'middle');
      const end = change('replace', '手机端登记即可', mid, 'end');
      if (kind === 'middleGone') rmSync(path('middle'));
      else if (kind === 'terminalRetired') change('retire', {}, end);
      else block(kind);
      break;
    }
    case 'cycle': case 'broken': case 'reverse': case 'crossRoot': case 'collision':
      legacy(log, kind, content);
      break;
    case 'prod': create({ content, appliesWhen: env('production') }); break;
    case 'region': case '?specific': {
      const item = create({ content, appliesWhen: { dimension: 'region', value: 'cn' } });
      if (kind === '?specific') probe.expected = item;
      break;
    }
    case 'narrowed': change('replace', { content: '可在网上核销', appliesWhen: env('prod') }, create(content)); break;
    case 'prefix': case 'suffix': case 'extension': case 'underscore': case 'fullWidth':
      create({ content: '等供应商寄回签样', aliases: [content] });
      change('replace', '轮班时交接纸本', create(content));
      break;
    default: throw Error('Unrecognized lifecycle fixture');
  }
  assert.equal(Boolean(probe.expected), kind.startsWith('?'));
  return probe;
}

function emptyReport() {
  return {
    total: 0,
    direct: { total: 0, correct: 0 },
    positive: { total: 0, directTop2: 0, direct: 0, shadowTop2: 0, union: 0, directOnly: 0,
      shadowOnly: 0, missed: 0, oversized: 0 },
    negative: { total: 0, falseShadow: 0, directNonempty: 0, unionNonempty: 0 },
    lifecycle: { total: 0, passed: 0 },
    failed: { direct: [], directPositive: [], shadowPositive: [], unionPositive: [], negative: [], lifecycle: [] },
    groups: {},
  };
}

// PR1 is scored on the unique direct endpoint. P compares separate ranks and the union.
// N rejects any association, even if a direct search would have found the same item.
// L demands silence on disallowed items and requires the authorized direct controls.
// A silent lookup (A1.5) receives no positive credit for associations.
export function runHoldout(store, lookup, followup, options = {}) {
  assert.equal(typeof lookup, 'function');
  const report = emptyReport();
  const { failed, positive: p } = report;
  if (options.select) {
    report.controls = {
      direct: { total: 0, direct: 0, selected: 0, timeouts: 0 },
      lifecycle: { total: 0, direct: 0, selected: 0, timeouts: 0 },
    };
    failed.controls = [];
  }
  const dir = mkdtempSync(join(tmpdir(), 'stormic-holdout-'));
  const queries = new Set();
  try {
    const fresh = name => fixture(store, join(dir, name));
    function group(prefix, index) {
      const key = prefix + String(index + 1).padStart(2, '0');
      const counts = { total: 0, passed: 0 };
      report.groups[key] = counts;
      return counts;
    }
    function next(prefix, bucket, counts, query) {
      assert.ok(query.trim() && !queries.has(query), 'Empty or duplicate holdout query');
      queries.add(query);
      report.total++;
      counts.total++;
      return prefix + String(++bucket.total).padStart(2, '0');
    }
    function evaluate(cwd, query, id, target, canRead = allow) {
      const stats = { unavailable: 0, oversized: 0 };
      const log = store.memoryLog(cwd);
      const before = readFileSync(log);
      const start = performance.now();
      const hits = store.recallMemories(cwd, primary, query, stats, canRead);
      const shadow = id.startsWith('D') ? [] : lookup(cwd, primary, query, canRead);
      assert.ok(Array.isArray(shadow), 'Expected a synchronous candidate array');
      const group = options.group ?? (followup ? 'followup' : 'original');
      const simulation = options.select?.({ cwd, root: primary, query, canRead, hits, shadow, group, id,
        target: target && { ...target } });
      if (/^[PN]/.test(id)) {
        options.observe?.(scoreQuestion({ group, id, target, hits, shadow, simulation,
          elapsedMs: performance.now() - start }));
      } else if (report.controls) {
        // A timeout on a denied probe must not be mistaken for correctly returning nothing.
        const counts = id.startsWith('D') ? report.controls.direct : report.controls.lifecycle;
        const timedOut = simulation?.timedOut === true;
        const passes = route => !timedOut && Array.isArray(route) &&
          (target ? unique(route, target) : !route.length);
        const direct = passes(simulation?.direct);
        const selected = passes(simulation?.selected);
        counts.total++;
        if (timedOut) counts.timeouts++;
        if (direct) counts.direct++;
        if (selected) counts.selected++;
        if (!direct || !selected) failed.controls.push({ id, direct, selected, timedOut });
      }
      assert.ok(before.equals(readFileSync(log)), 'Read-only probe changed the memory journal');
      return { hits, shadow, stats };
    }
    for (const [index, rows] of Object.values(followup?.direct ?? direct).entries()) {
      const counts = group('D', index);
      for (const [query, initial, ...updates] of rows) {
        const id = next('D', report.direct, counts, query);
        const f = fresh(id);
        const original = row(initial);
        let target = f.create(original);
        for (const value of updates) target = f.change('replace', value, target);
        const code = original.aliases?.at(-1) ?? original.topics?.[0] ?? original.content.match(/[a-z]+[-_]?\d+[a-z\d]*/i)?.[0];
        assert.ok(code, 'Missing identifier in ' + id);
        f.create({ content: '签收后保留原件', aliases: [code + '0'] });
        f.create('X' + code + ' 夜班由保安代交');
        const { hits } = evaluate(f.cwd, query, id, target);
        if (unique(hits, target)) { report.direct.correct++; counts.passed++; }
        else failed.direct.push(id);
      }
    }
    for (const [index, [prior, distractor, ...questions]] of Object.values(followup?.positive ?? positive).entries()) {
      const counts = group('P', index);
      const f = fresh('positive-' + index);
      const target = f.lesson(prior);
      f.lesson(distractor);
      f.lesson('台账里按季度填写运费，沿用去年的汇率。');
      for (const query of questions) {
        const id = next('P', p, counts, query);
        const { hits, shadow, stats } = evaluate(f.cwd, query, id, target);
        const exact = contains(hits, target);
        const related = contains(shadow.slice(0, 2), target);
        p.oversized += stats.oversized;
        if (contains(hits.slice(0, 2), target)) p.directTop2++;
        if (exact) p.direct++;
        else failed.directPositive.push(id);
        if (related) { p.shadowTop2++; counts.passed++; }
        else failed.shadowPositive.push(id);
        if (exact || related) p.union++;
        else { p.missed++; failed.unionPositive.push(id); }
        if (exact && !related) p.directOnly++;
        if (related && !exact) p.shadowOnly++;
      }
    }
    for (const [index, [history, ...questions]] of Object.values(followup?.negative ?? negative).entries()) {
      const counts = group('N', index);
      const f = fresh('negative-' + index);
      for (const prior of [history].flat()) f.lesson(prior);
      for (const query of questions) {
        const id = next('N', report.negative, counts, query);
        const { hits, shadow } = evaluate(f.cwd, query, id);
        if (hits.length) report.negative.directNonempty++;
        if (hits.length || shadow.length) report.negative.unionNonempty++;
        if (shadow.length) { report.negative.falseShadow++; failed.negative.push(id); }
        else counts.passed++;
      }
    }
    for (const [index, rows] of Object.values(followup?.lifecycle ?? lifecycle).entries()) {
      const counts = group('L', index);
      for (const [kind, content, query] of rows) {
        const id = next('L', report.lifecycle, counts, query);
        const { cwd, canRead, expected } = prepareLifecycle(store, fresh(id), kind, content);
        const { hits, shadow } = evaluate(cwd, query, id, expected, canRead);
        const ok = expected ? unique(hits, expected) && shadow.every(hit => same(hit, expected))
          : !hits.length && !shadow.length;
        if (ok) { report.lifecycle.passed++; counts.passed++; }
        else failed.lifecycle.push(id);
      }
    }
    assert.deepEqual([report.direct.total, p.total, report.negative.total, report.lifecycle.total], [40, 80, 80, 40]);
    assert.equal(queries.size, 240);
    return report;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
