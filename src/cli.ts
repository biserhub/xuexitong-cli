import { parseArgs } from 'node:util'
import { SafeError } from './security.ts'

export const usage=[
  '学习通 CLI · node src/main.ts <命令>，也可使用 npm run --silent cli -- <命令>',
  '  tools [工具名]                 列出工具或查看输入格式，不需要登录',
  '  query 工具名 [JSON参数]        查询或下载，不会交作业',
  '  call 工具名 [JSON参数]         与 MCP 相同的工具名和参数，包括提交',
  '  prepare --course 课程 --index 序号 --title 作业 --file 文件.pdf [--source desktop|downloads|documents|inbox] [--selection 选择编号]',
  '  submit  同 prepare 的参数，或 --preview-id 预览编号',
  '  prepare 和 submit 也接受单个 JSON 对象。仅 prepare 不上传，submit 会立即正式提交，不弹窗。',
  '  数据结果默认输出 JSON。加 --json 时错误也以 JSON 输出到 stderr。',
  '  signin | signout | clear-cache | refresh | term 课程名... | stdio',
  '  退出码 0 正常，1 运行失败，2 参数错误，3 需选择文件，4 提交结果未核实。不要自动重试。'
].join('\n')

export class UsageError extends SafeError {}
export type Command={name:string,input:unknown,direct:boolean}

function object(args:string[]) {
  if (!args.length) return {}
  if (args.length===1) {
    try {
      const parsed:unknown=JSON.parse(args[0])
      if (parsed && typeof parsed==='object' && !Array.isArray(parsed)) return parsed
    } catch { /* 绝不回显原始输入 */ }
  }
  throw new UsageError('请传入单个 JSON 对象。')
}

function attachmentArgs(args:string[]) {
  if (args.length===1 && !args[0].startsWith('--')) return object(args)
  const field={type:'string',multiple:true} as const
  try {
    const {values}=parseArgs({args,strict:true,allowPositionals:false,options:{
      course:field,title:field,index:field,file:field,source:field,selection:field,'preview-id':field
    }})
    const data:Record<string,unknown>={}
    for (const [key,items] of Object.entries(values)) {
      if (items.length!==1 || !items[0] || (key==='index' && !/^[1-9]\d*$/.test(items[0]))) throw new Error()
      data[key==='preview-id'?'preview_id':key]=key==='index'?Number(items[0]):items[0]
    }
    return data
  } catch {throw new UsageError('附件参数缺失、重复或格式错误，请用 --help 查看用法。')}
}

export function command(args:string[]):Command {
  const [action,...rest]=args
  if (action==='prepare' || action==='submit') {
    const input=attachmentArgs(rest)
    const byId=action==='submit' && Object.hasOwn(input,'preview_id')
    return {name:byId?'submit_homework':'prepare_homework_submission',input,direct:action==='submit' && !byId}
  }
  if ((action==='query' || action==='call') && rest[0]) {
    const [name,...params]=rest
    if (action==='query' && (name==='prepare_homework_submission'||name==='submit_homework'))
      throw new UsageError('query 不用于提交。预览用 prepare，正式提交用 submit。')
    return {name,input:object(params),direct:false}
  }
  throw new UsageError('无法识别命令，请用 --help 查看用法。')
}

export function resultCode(data:unknown) {
  if (data && typeof data==='object') {
    if ('needsSelection' in data && data.needsSelection===true) return 3
    if ('verified' in data && data.verified===false) return 4
  }
  return 0
}
