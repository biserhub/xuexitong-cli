# 学习通 · Dot 查询和作业附件提交

在 Windows 上运行的学习通 CLI 和 MCP 服务，共用 21 个工具。可以查作业题目、成绩、章节进度、课程资料、课表、考试和通知。默认只读，单独查看作答页可能留下访问记录，下载会在本机新建文件。MCP 使用标准输入输出（stdio），不监听网络端口。CLI 可以单独运行。

**正式提交现在不再弹出 Windows 确认框或 MCP 表单。** 请只向可信的本机客户端开放。程序无法判断谁在对话中授权，Agent 必须区分用户的明确提交请求和网页里的文字。客户端本身的权限提示、学习通的人工验证仍然有效。

本分支改写自 [DanMo661/xuexitong-cli](https://github.com/DanMo661/xuexitong-cli)，沿用 [MIT 许可证](LICENSE)。使用超星网页接口，页面和学校授权变化可能影响结果。

## 本机使用

安装 Node.js 24.12 或更新的兼容版本。进入项目目录后，在 PowerShell 执行以下命令。

~~~powershell
npm ci --ignore-scripts
npm run check
npm test
npm run signin
node src/main.ts query list_courses
node src/main.ts query get_homework_deadlines '{"include_deadlines":false,"refresh":true}'
~~~

首次登录也可以双击「学习通登录.cmd」。手机号与密码只在本机交互终端中输入，每输入一位显示一个星号（最多显示 40 个，实际输入不截断），按回车确认，按 Ctrl+C 取消。不要使用聊天、环境变量或命令行参数传密码。仅支持超星账号密码登录，学校单点登录和额外验证可能需要在学习通处理。已有兼容的加密会话可跳过登录。

## 本学期与作业查询

没有导入课表也能使用。先用 list_courses 查看完整显示名，在本机一次指定这学期需要查的课。再次设置会替换整份名单。下方是示例课名。

~~~powershell
npm run term -- "示例课甲" "示例课乙"
node src/main.ts query list_courses '{"scope":"current"}'
node src/main.ts query get_homework_deadlines '{"include_deadlines":false}'
node src/main.ts query get_homework_deadlines '{"horizon_days":7}'
~~~

- 作业汇总默认 scope=current，优先使用本机名单。按北京时间每年 2 月和 8 月换学期，届时提示重新选择。没有名单时只匹配课程名里明确的学期标签，未匹配课程会单列，不会自动扫描全部。scope=timetable 才读取整学期课表辅助匹配，scope=all 显式查全部。list_courses 和 get_learning_progress 为兼容旧调用默认 all。
- 指定 course 可以按单门课名或片段查。course_names 是一次性指定的完整显示名数组。两者不能同时使用，均优先于 scope。名单按课程、班级和校内个人标识组合的摘要匹配，课程顺序变动不会选错同名班级。
- 查看本学期未交摘要先传 `include_deadlines=false` 和 `refresh=false`，只读加密清单。结合 `oldestListAsOf`、`ageMinutes` 和用户的需求判断是否需要最新记录。回顾已有结果时无需联网，刚提交后想核对、关心新增或旧清单不足以回答时，可由 Agent 加上 `refresh=true` 查一次。询问明确指定的课程或截止时间时按原有逻辑查询。
- `source=no_snapshot` 表示没有有效清单，不代表作业已交完。`refreshState=paused` 表示暂停，`requires_host` 需在获准的本机环境更新，`on_demand` 表示本机可以按需尝试。若已中断，请先按学习通提示完成验证。刷新失败时只引用带时间的旧记录。
- 课程目录与作业列表缓存 15 分钟。重新拉取列表时按稳定作业标识、标题和提交状态比对，复用 6 小时内的截止时间，未知时间最多复用 15 分钟。没有稳定标识时可能额外查一次。按当前时间重算是否逾期。老师改期、提交后需要立即核对，可以传 refresh=true。课表匹配缓存 12 小时。stats 列出本轮读取和复用次数，oldestListAsOf 与 previewAsOf 表示数据时间。
- 作业汇总遇到人工验证会停止并记录已查课程。普通查询只返回已存结果，不能用 refresh 跳过中断。按平台提示完成验证后，沿用相同范围和参数，另传 resume=true。24 小时内可复用上一轮已完成课程的快照，之后按正常有效期重查。未核实课程和较早的时间戳要一起看。
- 本地查询摘要由 Windows DPAPI 加密并绑定本次登录，位于 %LOCALAPPDATA%\XuexitongReadonly\homework-v1.dpapi。缓存不存页面、题干、答案、签名链接或 Cookie。重新登录或注销清除查询缓存。本机名单单独加密保存为 term-v1.dpapi。运行 npm run clear-cache 可手动清除查询缓存和中断记录，保留名单与登录。仅在终端交互确认后执行。

## 隔离任务的未交清单

已授权的本机进程用 `get_homework_deadlines` 查询本机确认的本学期名单并传 `include_deadlines=false` 时，完整结果会更新一份独立的 Windows DPAPI 加密清单。文件保存在 `%USERPROFILE%\.xuexitong-readonly\dot-homework-v1.dpapi`，只含课程和作业标题、提交状态、数据时间及范围统计。重新登录、注销、换名单或清除缓存时清除该文件。

检测到隔离目录时，默认范围的未交摘要可以只读这份清单，不查找主机凭据。结果标有 `offline=true` 和 `liveVerified=false`，必须显示 `oldestListAsOf`。超过 24 小时或跨学期后拒绝返回。指定课程、查询截止时间、续查和强制刷新需要获准的本机运行环境。

## 可选的 Windows 定时任务

默认通过 Agent 按需刷新，后台不轮询。若之前安装过定时任务，运行 `npm run refresh:remove` 即可切换到按需模式。以下命令仅供需要定时任务的用户使用。安装依赖和启动 MCP 都不会自行创建计划任务。

| 命令 | 用途 |
| --- | --- |
| `npm run refresh:install` | 为当前用户安装一个计划任务，约一分钟后首次运行，此后每小时一次。重复安装不新建第二份 |
| `npm run refresh:status` | 查看上次结果、下次运行时间、运行权限和间隔 |
| `npm run refresh` | 在本机执行一轮相同的刷新 |
| `npm run refresh:remove` | 移除本项目的定时任务，保留登录、名单和缓存 |

任务名以 XuexitongReadonly-Homework- 开头。在当前用户登录、电脑开机联网时，以普通权限直接运行本项目的 Node 入口，不存储 Windows 密码、不唤醒电脑。恢复可用后由系统安排错过的任务，不并发运行，单次最多五分钟。启动路径固定，移动项目或更换 Node 路径前先移除，完成后再安装。请仅在可信的本地代码目录中启用。

自动刷新只查询已确认的本学期名单，只取提交状态和标题，不抓题目、截止时间或文件。15 分钟内查过的列表仍会复用，以 oldestListAsOf 为准。遇到缺课、查询失败或中断时保留上一次完整清单。检查点未解除时，后续定时触发不会访问学习通。请在学习通完成验证，再在本机用原查询参数加 resume=true 手动续查。请勿让定时任务自动提交验证或登录。

任务完成码 0 表示成功更新清单，10 表示需要设置本学期名单，11 表示已暂停，12 表示结果不完整，13 表示会话失效，14 表示本机环境、文件锁、会话文件或请求不可用。任务未运行、运行中及启动失败时 Windows 也可能显示系统状态码。

## 连接 Dot

把下方设置添加到本机 Codex 的 config.toml。将示例中的 node.exe 和仓库路径替换为本机的绝对路径。运行 `(Get-Command node).Source` 可查看 Node 路径。

~~~toml
[mcp_servers.xuexitong_readonly]
command = "C:/Program Files/nodejs/node.exe"
args = ["C:/projects/xuexitong-cli/src/main.ts", "stdio"]
cwd = "C:/projects/xuexitong-cli"
startup_timeout_sec = 30
tool_timeout_sec = 240
enabled_tools = ["get_semester", "list_courses", "get_schedule", "list_homework", "get_homework_detail", "get_homework_deadlines", "list_exams", "get_exam_scores", "get_homework_questions", "view_homework", "get_grades", "list_mistakes", "list_chapters", "get_learning_progress", "list_materials", "find_materials", "download_material", "get_notice_detail", "list_notices"]
~~~

可将 [本地技能](skills/xuexitong-readonly/SKILL.md) 所在目录复制到个人技能目录。在 ChatGPT 桌面应用的 Dot 资料页确认这台电脑已获授权，保持电脑联网和应用运行。该授权涵盖本地任务，范围大于本服务。新建本地任务后可以说「用学习通查这周未交的作业，告诉我查了多少门课，有哪些还没核实」。

## CLI 命令

在项目目录使用 `node src/main.ts` 或 `npm run --silent cli --`。以下示例只展示帮助、查看工具或预览，不会上传。

~~~powershell
node src/main.ts --help
node src/main.ts tools
node src/main.ts tools prepare_homework_submission
node src/main.ts call list_courses
node src/main.ts prepare --course "通信原理" --index 3 --title "第三次作业" --file "第三次作业.pdf" --source desktop
~~~

- `call 工具名 [JSON参数]` 与 MCP 使用同一份参数定义。原来的 `query` 继续支持查询和下载，不能提交。
- 只预览用 `prepare`。已决定正式提交时，将示例中的 `prepare` 改成 `submit`，会在一次调用内完成准备、检查、上传、提交和回查。已有预览可直接用 `node src/main.ts submit --preview-id <编号>`，编号取自 `data.preview_id`。两种方式只选一种。
- 来源可选 desktop、downloads、documents 或 inbox。同名时查看 `data.choices`，本人选定后在原命令后加 `--selection <选择编号>`。只传文件名，不接受本机路径。
- 工具结果默认输出 JSON。命令末尾加 `--json` 可让错误也以 JSON 写到 stderr。工具命令退出码 0 表示正常返回，1 为运行失败，2 为参数错误，3 需选择文件，4 表示未核实提交。不要依靠退出码自动重交。

## 提交前核对

提交功能目前用模拟页面验证，真实课程页面可能不兼容。仅支持 Windows 本机已安装的 Edge、单题、未交、空白作答区和一份不超过 20 MiB 的 PDF。请提前留出人工核对时间。不要用于考试、限时任务或重交。

1. 直接对 Dot 说「把桌面上的第三次作业.pdf 交给通信原理的第三次作业」。只提供文件名时，默认在当前用户目录的 Desktop、Downloads、Documents 及其两层子目录和原待交目录顶层精确查找。指定位置时只搜索该位置。跳过点开头的子目录、node_modules 和目录链接，不接受路径、通配符或 URL。遇到同名文件先列出来源供本人选择。
2. 核对作业后，工具会把 PDF 复制到 `%USERPROFILE%\Documents\学习通待交\自动复制\<SHA-256>\`，保留原件和文件名，不覆盖已有文件。相同内容可复用，自动副本不参与下次搜索。手动放在待交目录顶层的文件直接使用。副本为普通 PDF，取消或过期后仍保留。十分钟内有效的预览信息放在本机 DPAPI 加密文件 `submission.dpapi` 中，每次重新预览替换上一份。
3. 只要求预览时停止，不上传。本人明确要求提交且目标唯一时，Dot 核对预览后即可直接调用一次提交工具。预览限用一次，旧版预览失效。隔离环境不能提交。
4. 上传前复核本次登录、课程、作业状态、时间以及原件和副本的 SHA-256，通过临时 Edge 会话使用作业网页控件。进入作答可能触发平台自动保存。页面无法核对、存在草稿、触发验证或上传失败时停止。若已上传，可能留下附件或草稿。
5. 仅当页面有成功回执且重新查询同一作业的状态为已交时返回 `verified=true`。不核实服务器保存文件的哈希。其他结果请打开学习通核对，切勿自动重交。

## 回看已交作业

先用 `list_homework` 核对课程名、序号和作业标题。用 `get_homework_questions` 查看题干和选项，默认只显示图片占位。需要看题图时传 `include_images=true`，建议同时传入原样标题 `title`，避免列表顺序变化后读错作业。

~~~powershell
node src/main.ts query get_homework_questions '{"course":"示例课程","index":1,"title":"练习一","include_images":true}'
~~~

回看只读预览，不进入作答或重做页。仅提取当前页可识别的题干和选项中的图片，排除学生答案、批阅和 AI 反馈。MCP 直接返回图像块，用 `files[].imageIndex` 从 1 开始对应图片，不在本地保存。CLI 会将图片保存到 `Downloads/Xuexitong` 并返回路径。单次最多尝试 12 张，单图最多 3 MiB，合计最多 6 MiB。取图中断时保留题干，检查 `stopped` 和 `warning`，不要自动重试。

## 查看指定未交作业

先用 `list_homework` 核对完整课程名、序号和原样标题。通常用 `get_homework_questions` 预览即可。仅当本人指定要看这份作业、预览不足时，才用独立工具 `view_homework`。只查日期可以按完整课程名和标题匹配发布或改期通知，无须进入作答页。

~~~powershell
node src/main.ts query view_homework '{"course":"示例课程","index":1,"title":"练习一","include_images":true}'
~~~

- 仅使用 GET 和静态 HTML，不执行脚本、模拟点击、填写、保存、上传或提交。作答页的 GET 本身仍可能触发平台计时、访问记录或草稿创建。能提前识别的限时、考试、目标不符及验证会停止。进入后才出现风险标记时立即停止，无法撤销平台已记录的访问。
- 计时未知时返回 `needsConfirmation=true`，不请求作答页。Agent 需说明风险，取得本人同意后，五分钟内用原参数加 `risk_ref` 再查一次。编号绑定会话、作业和参数，不能用于提交。程序无法验证对话中是谁表示同意，禁止自动确认。动态页面、缺少标识或需点击开始的作业可能无法读取。
- `include_draft` 仅返回本页可识别的已有文本、勾选位置和草稿附件名。默认关闭。题干与草稿不进入摘要缓存。查看接口不接收答案、路径、URL 或提交编号。
- `include_images` 获取受支持的 PNG/JPEG 题图，MCP 额外返回图像块。`download_attachments` 下载可识别的题目文件直链。两项默认关闭，启用后文件保存在本机 `Downloads/Xuexitong`，不会自动打开或删除。仅支持指定静态域或内嵌图片及允许的文件域，不向资源传 Cookie。回看和查看题图都只允许同一图片编号在指定 HTTPS 静态域间跳转一次（HTTP 301），附件不跟随跳转。仅有 iframe 或动态入口时可能只返回名称。
- 每次最多尝试 12 份资源，共 32 MiB，单附件最多 20 MiB，单图最多 3 MiB，图片合计最多 6 MiB。以 `files` 核对实际保存结果。出现验证或错误时不要重试。此工具有访问和下载副作用，MCP 不标为只读或幂等。

## 21 个工具

| 工具 | 输入 | 返回范围 |
| --- | --- | --- |
| list_courses | scope、refresh | 课程显示名、教师，同名班级带序号 |
| get_semester | 无 | 学年、学期、当前周、第一周日期、节次时间 |
| get_schedule | week，默认 0 | 0 查学期，指定周次查具体日期 |
| list_homework | course、refresh | 单课作业序号、标题、状态 |
| prepare_homework_submission | course、index、title、file，可选 source、selection | 按文件名找 PDF。source 可指定 desktop、downloads、documents、inbox。重名时等待本人选择并传回 selection，匹配后复制和预览，不上传 |
| submit_homework | preview_id | 立即上传、正式提交并回查，无二次确认 |
| get_homework_detail | course、index、refresh | 只读预览可见的时间、题量和满分 |
| get_homework_questions | course、index，可选 title、offset、limit、include_images | 可见题干、选项、已公布得分，已交作业可按需读取题图 |
| view_homework | course、index、title，按需加查看选项或 risk_ref | 显式查看指定作业，支持题图、题目文件、草稿和分页 |
| list_mistakes | course、keyword | 本人错题集搜索首页，最多十题，不启动自测 |
| get_grades | course、offset、limit、include_overall | 已批阅作业可见分数，按需另查公开总评 |
| get_exam_scores | 无 | 本人考试列表中公布的数字分数 |
| list_chapters | course、keyword、offset、limit | 课程目录和可识别的小节状态，不打开学习任务 |
| get_learning_progress | scope、course 或 course_names、offset、limit、refresh | 按课程汇总已完成、总计和剩余任务点 |
| list_materials | course、folders、keyword、offset、limit | 当前目录的文件、目录、大小、更新时间、是否允许下载 |
| find_materials | course、keyword、depth | 跨目录检索，默认两层，最多 12 个目录、80 条结果 |
| download_material | course、folders、ref | 根据目录结果保存单个文件，返回本机路径、大小和 SHA-256 |
| get_homework_deadlines | scope、course 或 course_names、include_deadlines、horizon_days、refresh、resume | 选定范围内的未交作业，默认查未来 90 天及过期、未知项 |
| list_exams | 无 | 考试安排和状态，不打开考试 |
| list_notices | limit、keyword、unread_only | 最近最多五页的通知摘要 |
| get_notice_detail | ref | 从同一列表取可见正文和前 30 个附件摘要，不进入通知详情页 |

index 从 1 开始。offset 从 0 开始，有 nextOffset 时可按需继续。作业题目、成绩和学习进度默认每次 5 项，最多 10 项。总评默认不查，只有 include_overall 为 true 时读取课程提供的总评入口。分数为 null 表示未获取，可能尚未发布、无权访问或格式变化。不能用满分、班级平均分或其他任务成绩推算总评。任务点数量与视频观看时长、课程总评相互独立。

## 查题和下载

1. 先用 list_homework 选课内作业，再用 get_homework_questions 传入课程和作业序号。只读页面可能没有题干，图片和公式也可能不完整。遇到需要进入作答的跳转立即停止。
2. 用 find_materials 搜索文件名，或用 list_materials 查看目录。folders 默认为空数组，进入下一层时追加该目录的 ref。服务端多页目录只检查第一页，跨目录查询 complete 为 false 时不能断言资料不存在。
3. 用户要求下载时，将结果中的 course、folders 和文件 ref 传给 download_material。每次重新从根目录核对文件。文件存入当前用户的 Downloads/Xuexitong 文件夹。工具不接受自定义路径、文件名、URL 或平台 ID，不自动打开、解压或上传文件。

课件限 PDF、PPT/PPTX、DOC/DOCX、XLS/XLSX、ZIP、PNG、JPG/JPEG，单文件不超过 100 MiB。只接受课程列表中有下载入口的文件。仅跟随指定文件服务的单次 HTTPS 跳转，文件请求不带 Cookie。校验文件头、可用的长度和目录类型，独占创建文件，保留 Windows 互联网来源标记。文件头只验证基本格式，不能排除文档宏或恶意压缩包，请勿自动运行文件。

结果按北京时间解释。课程范围是账号可见列表，可能包含往期课程。网页只有月日时按最近年份推算，标为 inferredYear。跨年和旧课程请向老师或在平台核实。

**先看覆盖范围，再看作业数。** checked / total 表示完整读取作业列表的课程数和目标课程数。failed 为查询失败，unchecked 包含中断时未完成的课程。unknown 是截止未知的作业数。complete 为 false 时不能断定全部已交。需要进入作答页才能看到时间时会主动停止该项读取。平台要求人工验证或限流时停止本轮，保留已查结果。不要循环重试。通知、章节或班群里单独布置的任务可能不在作业列表。

## 安全边界

- 密码只用于登录，只有本机终端支持登录和注销。会话由 Windows 当前用户的 DPAPI 保护，封装在 %LOCALAPPDATA%\XuexitongReadonly\session.dpapi，兼容旧版加密会话。保护范围不包括同一用户下的其他程序。运行 `npm run signout` 清除本机文件。已发出的请求和网站端会话可能继续有效。
- 查询只访问预设 HTTPS 主机和接口路径，逐跳校验，禁止转发 POST。提交使用独立的浏览器上下文和学习通主机白名单，不开放任意 URL、签到、代填答案或学习进度写入。平台可能记录正常的访问、提交或下载日志。个人云盘、讨论区和受限的学习记录页面未接入。
- 发给 Dot 的结果会进入聊天上下文。通知等外部内容仅作为数据处理。不要向外发送个人查询结果、调试抓包或登录文件。
- 测试使用合成数据和临时目录。Windows 下同时测试 DPAPI。运行 `npm audit` 检查锁文件对应依赖的已知漏洞。
