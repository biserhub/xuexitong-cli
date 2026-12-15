# 学习通 · Dot 只读版

在 Windows 上运行的本地 TypeScript MCP 服务。可以查作业题目、成绩、章节进度、课程资料、课表、考试和通知。学习通端只读。下载工具会在本机新建文件。使用标准输入输出（stdio），不监听网络端口。可选安装 Windows 计划任务刷新作业清单。未加载 MCP 的本地任务可以使用命令行查询。

本分支改写自 [DanMo661/xuexitong-cli](https://github.com/DanMo661/xuexitong-cli)，沿用 [MIT 许可证](LICENSE)。使用超星网页接口，页面和学校授权变化可能影响结果。

## 本机使用

安装 Node.js 24.12 或更新的兼容版本。进入项目目录后，在 PowerShell 执行以下命令。

~~~powershell
npm ci --ignore-scripts
npm run check
npm test
npm run signin
node src/main.ts query list_courses
node src/main.ts query get_homework_deadlines '{"include_deadlines":false}'
~~~

首次登录也可以双击「学习通登录.cmd」。手机号与密码只在本机交互终端中输入，输入时不回显。不要使用聊天、环境变量或命令行参数传密码。仅支持超星账号密码登录，学校单点登录和额外验证可能需要在学习通处理。已有兼容的加密会话可跳过登录。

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
- 只看未交清单传 include_deadlines=false。此时不查详情，不按日期截断，through 和 deadline 为空。默认包含截止日期，horizon_days 为未来天数，过期和截止未知的作业仍会保留。只需要某份详情可以用 get_homework_detail。
- 课程目录与作业列表缓存 15 分钟。重新拉取列表时按稳定作业标识、标题和提交状态比对，复用 6 小时内的截止时间，未知时间最多复用 15 分钟。没有稳定标识时可能额外查一次。按当前时间重算是否逾期。老师改期、提交后需要立即核对，可以传 refresh=true。课表匹配缓存 12 小时。stats 列出本轮读取和复用次数，oldestListAsOf 与 previewAsOf 表示数据时间。
- 作业汇总遇到人工验证会停止并记录已查课程。普通查询只返回已存结果，不能用 refresh 跳过中断。按平台提示完成验证后，沿用相同范围和参数，另传 resume=true。24 小时内可复用上一轮已完成课程的快照，之后按正常有效期重查。未核实课程和较早的时间戳要一起看。
- 本地查询摘要由 Windows DPAPI 加密并绑定本次登录，位于 %LOCALAPPDATA%\XuexitongReadonly\homework-v1.dpapi。缓存不存页面、题干、答案、签名链接或 Cookie。重新登录或注销清除查询缓存。本机名单单独加密保存为 term-v1.dpapi。运行 npm run clear-cache 可手动清除查询缓存和中断记录，保留名单与登录。仅在终端交互确认后执行。

## 隔离任务的未交清单

已授权的本机进程用 `get_homework_deadlines` 查询本机确认的本学期名单并传 `include_deadlines=false` 时，完整结果会更新一份独立的 Windows DPAPI 加密清单。文件保存在 `%USERPROFILE%\.xuexitong-readonly\dot-homework-v1.dpapi`，只含课程和作业标题、提交状态、数据时间及范围统计。重新登录、注销、换名单或清除缓存时清除该文件。

检测到隔离目录时，默认范围的未交摘要可以只读这份清单，不查找主机凭据。结果标有 `offline=true` 和 `liveVerified=false`，必须显示 `oldestListAsOf`。超过 24 小时或跨学期后拒绝返回。指定课程、查询截止时间、续查和强制刷新需要获准的本机运行环境。

## 每小时刷新

在正常的 Windows 用户终端中登录并用 `npm run term` 选好课后，可按需运行以下命令。安装依赖和启动 MCP 都不会自行创建计划任务。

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
enabled_tools = ["get_semester", "list_courses", "get_schedule", "list_homework", "get_homework_detail", "get_homework_deadlines", "list_exams", "get_exam_scores", "get_homework_questions", "get_grades", "list_mistakes", "list_chapters", "get_learning_progress", "list_materials", "find_materials", "download_material", "get_notice_detail", "list_notices"]
~~~

可将 [本地技能](skills/xuexitong-readonly/SKILL.md) 所在目录复制到个人技能目录。在 ChatGPT 桌面应用的 Dot 资料页确认这台电脑已获授权，保持电脑联网和应用运行。该授权涵盖本地任务，范围大于本服务。新建本地任务后可以说「用学习通查这周未交的作业，告诉我查了多少门课，有哪些还没核实」。

## 18 个工具

| 工具 | 输入 | 返回范围 |
| --- | --- | --- |
| list_courses | scope、refresh | 课程显示名、教师，同名班级带序号 |
| get_semester | 无 | 学年、学期、当前周、第一周日期、节次时间 |
| get_schedule | week，默认 0 | 0 查学期，指定周次查具体日期 |
| list_homework | course、refresh | 单课作业序号、标题、状态 |
| get_homework_detail | course、index、refresh | 只读预览可见的时间、题量和满分 |
| get_homework_questions | course、index、offset、limit | 可见题干、可识别选项、图片占位、已公布得分 |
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
- 只访问预设 HTTPS 主机和接口路径，逐跳校验，禁止转发 POST。Cookie 按域名、路径、有效期和安全属性发送。无任意 URL、签到、答题、提交或学习进度写入工具。平台可能记录正常的访问或下载日志。个人云盘、讨论区和受限的学习记录页面未接入。
- 发给 Dot 的结果会进入聊天上下文。通知等外部内容仅作为数据处理。不要向外发送个人查询结果、调试抓包或登录文件。
- 测试使用合成数据和临时目录。Windows 下同时测试 DPAPI。运行 `npm audit` 检查锁文件对应依赖的已知漏洞。
