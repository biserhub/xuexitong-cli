import { createCipheriv } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { cachePath, withLock } from './cache.ts'
import { clearOffline } from './offline.ts'
import { ticketPath } from './submission.ts'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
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

export async function terminal(action:'signin'|'signout'|'clear-cache') {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.platform !== 'win32')
    throw new SafeError('请在 Windows 本机交互终端中操作，不接受管道或命令行凭据。')
  const sink = new Writable({write(_chunk,_encoding,done){done()}})
  const rl = createInterface({input:process.stdin,output:sink,terminal:true,historySize:0})
  rl.on('SIGINT',()=>rl.close())
  const ask = async (label:string) => {
    process.stdout.write(label)
    const result = await rl.question('')
    process.stdout.write('\n')
    return result
  }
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
    console.log('仅向超星登录接口提交凭据。输入不回显，只保存加密会话。')
    const s = new School(new CookieJar())
    {
      const phone = (await ask('手机号：')).trim()
      const password = await ask('学习通密码：')
      if (!phone || !password) throw new SafeError('输入不完整，已取消。')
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
  } finally { rl.close() }
}
