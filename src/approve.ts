import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { Server } from '@modelcontextprotocol/sdk/server/index.js'

// 只接受 MCP 客户端直接收集的答复，或 Windows 本人点击。模型参数不能代替授权。
export async function approve(server:Server,message:string,signal:AbortSignal) {
  if (signal.aborted) return false
  if (server.getClientCapabilities()?.elicitation?.form) {
    const result=await server.elicitInput({mode:'form',message,requestedSchema:{
      type:'object',properties:{confirm:{type:'boolean',title:'我已核对，允许上传并正式提交',default:false}},
      required:['confirm']
    }},{timeout:90000,signal}).catch(()=>null)
    return result?.action==='accept' && result.content?.confirm===true && !signal.aborted
  }
  if (process.platform!=='win32' || !process.env.SystemRoot) return false
  const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const script=[
    "$ErrorActionPreference='Stop'",
    '[Console]::InputEncoding=[Text.Encoding]::UTF8',
    '$text=[Console]::In.ReadToEnd()',
    '$shell=New-Object -ComObject WScript.Shell',
    'if ($shell.Popup($text,85,"Dot - Xuexitong",4+48+256+4096) -eq 6) { exit 0 }',
    'exit 1'
  ].join(';')
  return new Promise<boolean>(resolve=>{
    const p=spawn(exe,['-NoProfile','-NonInteractive','-Command',script],
      {windowsHide:true,timeout:90000,signal,stdio:['pipe','ignore','ignore']})
    p.on('error',()=>resolve(false))
    p.stdin.on('error',()=>resolve(false))
    p.on('close',code=>resolve(code===0 && !signal.aborted))
    p.stdin.end(message,'utf8')
  })
}
