import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { CookieJar, Cookie } from 'tough-cookie'
import { z } from 'zod'

// 只有本程序的固定消息可越过 MCP 边界。HTTP、解析器、DPAPI 的异常可能含私密参数。
export class SafeError extends Error {}
export class AuthError extends SafeError {
  constructor() { super('未登录或会话失效，请在本机终端运行 npm run signin。') }
}
export const isolatedDirectory=(path:string)=>/(?:^|[\\/])#!sandbox(?:[.\\/]|$)/i.test(path)
// 隔离任务的 LOCALAPPDATA 可能指向临时目录。目录缺失无法证明真实会话失效。
export function missingSession(path:string) {
  if (isolatedDirectory(path))
    return new SafeError('当前任务使用隔离的本地数据目录，无法判断学习通登录状态。请通过已连接电脑上的 MCP 或获准的本机查询验证，不要重复登录。')
  return new SafeError('当前运行环境未找到学习通会话。请先核对本机 Windows 用户和运行环境，确认未登录后再运行 npm run signin。')
}
export function message(e: unknown) {
  return e instanceof SafeError ? e.message : '请求未完成，请检查网络和本机登录，或稍后重试。'
}
export const hosts = new Set(['i', 'passport2', 'mooc1', 'mooc2-ans', 'kb', 'mooc1-api', 'notice', 'stat2-ans']
  .map(h => h + '.chaoxing.com'))

// 密钥绑定当前 Windows 用户。参数为固定脚本，敏感字节只经匿名管道传递。
function crypt(bytes: Buffer, action: 'Protect' | 'Unprotect'): Buffer {
  if (process.platform !== 'win32' || !process.env.SystemRoot) throw new SafeError('需要 Windows DPAPI。')
  const ps = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$m=New-Object System.IO.MemoryStream',
    '[Console]::OpenStandardInput().CopyTo($m)',
    '$b=[Security.Cryptography.ProtectedData]::' + action + '($m.ToArray(),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::OpenStandardOutput().Write($b,0,$b.Length)'
  ].join(';')
  const r = spawnSync(ps, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script],
    {input:bytes, windowsHide:true, timeout:12000, maxBuffer:1024*1024})
  if (r.status !== 0 || !r.stdout?.length) throw new SafeError('Windows 无法保护或解密会话，请核对当前用户。')
  return r.stdout
}

export function sessionPath() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA)
    throw new SafeError('需要 Windows 当前用户的本地应用数据目录。')
  return join(process.env.LOCALAPPDATA, 'XuexitongReadonly', 'session.dpapi')
}

// 兼容前一版本的 DPAPI 数据结构，保留同名 Cookie、主机边界、路径及过期时间。
const stored = z.array(z.object({
  name:z.string().min(1), value:z.string(), domain:z.string().min(1), domain_specified:z.boolean(),
  path:z.string().startsWith('/'), secure:z.boolean(), expires:z.number().nullable()
})).max(500)

export function restore(rows: unknown) {
  const jar = new CookieJar()
  for (const row of stored.parse(rows)) {
    const domain = row.domain.toLowerCase().replace(/^\./,'')
    if ((!hosts.has(domain) && domain !== 'chaoxing.com') ||
        (row.expires !== null && row.expires * 1000 <= Date.now())) continue
    if (/[\x00-\x1f;\x7f]/.test(row.name + row.value) || row.name.includes('=')) continue
    const cookie = new Cookie({
      key:row.name, value:row.value, path:row.path, domain, hostOnly:!row.domain_specified,
      secure:row.secure, httpOnly:true,
      expires:row.expires === null ? 'Infinity' : new Date(row.expires * 1000)
    })
    jar.setCookieSync(cookie, 'https://' + domain + '/')
  }
  if (!jar.serializeSync()?.cookies.length) throw new AuthError()
  return jar
}

export function records(jar: CookieJar) {
  return (jar.serializeSync()?.cookies ?? []).flatMap(item => {
    const c = Cookie.fromJSON(item)
    if (!c?.domain || !c.path || !c.key || c.TTL() <= 0 ||
        (!hosts.has(c.domain) && c.domain !== 'chaoxing.com')) return []
    const expiry = c.expiryTime(c.creation instanceof Date ? c.creation : new Date())
    return [{
      version:0, name:c.key, value:c.value, port:null, port_specified:false,
      domain:c.domain, domain_specified:!c.hostOnly, domain_initial_dot:false,
      path:c.path, path_specified:true, secure:c.secure,
      expires:typeof expiry === 'number' && Number.isFinite(expiry) ? Math.floor(expiry/1000) : null,
      discard:expiry === Infinity, comment:null, comment_url:null, rest:{HttpOnly:null}, rfc2109:false
    }]
  })
}

export async function openSession(path = sessionPath()) {
  let bytes: Buffer
  try { bytes = await readFile(path) }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw missingSession(path)
    throw new SafeError('无法读取本机加密会话。')
  }
  const clear = crypt(bytes,'Unprotect')
  try { return {jar:restore(JSON.parse(clear.toString('utf8'))),binding:createHash('sha256').update(bytes).digest('hex')} }
  finally { clear.fill(0) }
}

export async function loadSession(path = sessionPath()) {
  return (await openSession(path)).jar
}

export async function readProtected(path:string):Promise<unknown> {
  const bytes=await readFile(path)
  if (bytes.length>1024*1024) throw new SafeError('加密缓存过大。')
  const clear=crypt(bytes,'Unprotect')
  try { return JSON.parse(clear.toString('utf8')) }
  finally { clear.fill(0) }
}

export async function writeProtected(path:string, data:unknown) {
  const clear = Buffer.from(JSON.stringify(data))
  let sealed: Buffer
  try { sealed = crypt(clear,'Protect') } finally { clear.fill(0) }
  await mkdir(dirname(path), { recursive:true })
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(tmp, sealed, {flag:'wx',mode:0o600})
    await rename(tmp,path)
  } finally { await rm(tmp,{force:true}) }
}

export async function saveSession(jar: CookieJar, path = sessionPath()) {
  const rows = records(jar)
  restore(rows)
  await writeProtected(path,rows)
}
