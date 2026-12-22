import { createCipheriv } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { cachePath, withLock } from './cache.ts'
import { clearOffline } from './offline.ts'
import { ticketPath } from './submission.ts'
import { createInterface } from 'node:readline/promises'
import { type Readable, Writable } from 'node:stream'
import { CookieJar } from 'tough-cookie'
import { School } from './http.ts'
import { SafeError, saveSession, sessionPath, message } from './security.ts'
import { listCourses } from './study.ts'

// 与超星网页登录表单兼容的固定参数。磁盘会话另用 Windows DPAPI。
function encode(value:string) {
  const key = Buffer.from('u2oh6Vu^HWe4_AES')
  const cipher = createCipheriv('aes-128-cbc',key,key)
  return Buffer.concat([cipher.update(value,'utf8'), cipher.final()]).toString('base64')
}

export async function signIn(s:School, phone:string, password:string) {
  const response = await s.read('login',{
    fid:'-1',uname:encode(phone),password:encode(password),refer:'https%3A%2F%2Fi.chaoxing.com',
    t:'true',forbidotherlogin:'0',validate:'',doubleFactorLogin:'0',independentId:'0'
  })
  if (JSON.parse(response)?.status !== true)
    throw new SafeError('超星未确认登录，请在学习通检查账号或额外验证要求。')
}

// readline 的原始回显始终丢弃，只根据编辑后的长度绘制星号，不输出字符或按键内容。
export function maskedPrompt(input:Readable,output:Writable) {
  const sink = new Writable({write(_chunk,_encoding,done){done()}})
  const rl = createInterface({input,output:sink,terminal:true,historySize:0})
  const cancel=new AbortController()
  rl.on('SIGINT',()=>rl.close())
  rl.on('close',()=>cancel.abort())
  const ask = async (label:string) => {
    output.write(label)
    let shown=0
    const update=(_value:string|undefined,key:{name?:string})=>{
      if (cancel.signal.aborted || key.name==='return' || key.name==='enter') return
      const length=Math.min(40,Array.from(rl.line).length)
      if (length>shown) output.write('*'.repeat(length-shown))
      if (length<shown) output.write('\b \b'.repeat(shown-length))
      shown=length
    }
    const answer=rl.question('',{signal:cancel.signal})
    input.on('keypress',update)
    try {return await answer}
    catch {throw new SafeError('输入已取消。')}
    finally {
      input.off('keypress',update)
      output.write('\n')
    }
  }
  return {ask,close:()=>rl.close()}
}

export async function terminal(action:'signin'|'signout'|'clear-cache') {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.platform !== 'win32')
    throw new SafeError('请在 Windows 本机交互终端中操作，不接受管道或命令行凭据。')
  const {ask,close}=maskedPrompt(process.stdin,process.stdout)
  try {
    await mkdir(dirname(sessionPath()),{recursive:true})
    if (action!=='signin') {
      const target=action==='signout'?'登录和查询缓存':'查询缓存'
      if ((await ask('清除本机'+target+'？输入 y 确认 [y/N] ')).trim().toLowerCase()==='y') {
        await withLock(async()=>{
          await rm(cachePath(),{force:true})
            await rm(ticketPath(),{force:true})
          if (action==='signout') await rm(sessionPath(),{force:true})
          await clearOffline()
        })
        console.log('已清除本机'+target+'。')
      }
      return
    }
    console.log('手机号和密码输入时显示星号，按回车确认，按 Ctrl+C 取消。仅向超星登录接口提交，只保存加密会话。')
    const s = new School(new CookieJar())
    {
      const phone = (await ask('手机号：')).trim().replace(/[０-９]/g,n=>String(n.charCodeAt(0)-0xff10))
      if (!phone) throw new SafeError('未输入手机号，已取消。')
      const password = await ask('学习通密码：')
      if (!password) throw new SafeError('未输入密码，已取消。')
      await signIn(s,phone,password)
    }
    for (;;) {
      try {
        const count = (await listCourses(s)).length
        await withLock(async()=>{
          await clearOffline()
          await saveSession(s.jar)
          await rm(ticketPath(),{force:true})
          await rm(cachePath(),{force:true})
        })
        console.log('登录成功，已核实 '+count+' 门课。')
        return
      } catch (e) {
        console.error(message(e))
        if ((await ask('仅重试验证，不重新提交密码？[y/N] ')).trim().toLowerCase()!=='y')
          throw new SafeError('未保存本次登录。')
      }
    }
  } finally {
    close()
    // Windows 控制台可能仍有挂起的读取，结束问答后不再让它阻止 CLI 退出。
    process.stdin.unref()
  }
}
