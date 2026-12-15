# 学习通 · Dot 只读版

在 Windows 上运行的本地 TypeScript MCP 服务。可以查作业题目、成绩、章节进度、课程资料、课表、考试和通知。学习通端只读。下载工具会在本机新建文件。使用标准输入输出（stdio），不监听网络端口，不运行桌面窗口或定时任务。未加载 MCP 的本地任务可以使用命令行查询。

本分支改写自 [DanMo661/xuexitong-cli](https://github.com/DanMo661/xuexitong-cli)，沿用 [MIT 许可证](LICENSE)。使用超星网页接口，页面和学校授权变化可能影响结果。

## 本机使用

安装 Node.js 24.12 或更新的兼容版本。进入项目目录后，在 PowerShell 执行以下命令。

~~~powershell
npm ci --ignore-scripts
npm run check
npm test
npm run signin
node src/main.ts query list_courses
node src/main.ts query get_homework_deadlines '{"horizon_days":7}'
~~~

首次登录也可以双击「学习通登录.cmd」。手机号与密码只在本机交互终端中输入，输入时不回显。不要使用聊天、环境变量或命令行参数传密码。仅支持超星账号密码登录，学校单点登录和额外验证可能需要在学习通处理。已有兼容的加密会话可跳过登录。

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
| list_courses | 无 | 课程显示名、教师，同名班级带序号 |
| get_semester | 无 | 学年、学期、当前周、第一周日期、节次时间 |
| get_schedule | week，默认 0 | 0 查学期，指定周次查具体日期 |
| list_homework | course | 单课作业序号、标题、状态 |
| get_homework_detail | course、index | 只读预览可见的时间、题量和满分 |
| get_homework_questions | course、index、offset、limit | 可见题干、可识别选项、图片占位、已公布得分 |
| list_mistakes | course、keyword | 本人错题集搜索首页，最多十题，不启动自测 |
| get_grades | course、offset、limit、include_overall | 已批阅作业可见分数，按需另查公开总评 |
| get_exam_scores | 无 | 本人考试列表中公布的数字分数 |
| list_chapters | course、keyword、offset、limit | 课程目录和可识别的小节状态，不打开学习任务 |
| get_learning_progress | course 可选、offset、limit | 按课程汇总已完成、总计和剩余任务点 |
| list_materials | course、folders、keyword、offset、limit | 当前目录的文件、目录、大小、更新时间、是否允许下载 |
| find_materials | course、keyword、depth | 跨目录检索，默认两层，最多 12 个目录、80 条结果 |
| download_material | course、folders、ref | 根据目录结果保存单个文件，返回本机路径、大小和 SHA-256 |
| get_homework_deadlines | course 可选、horizon_days 默认 90 | 汇总未交作业，保留过期项与未知项 |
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
