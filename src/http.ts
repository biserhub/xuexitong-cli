import { request } from 'node:https'
import { CookieJar } from 'tough-cookie'
import { parseDocument } from 'htmlparser2'
import { workVerification } from './parse.ts'
import { StudyCache } from './cache.ts'
import { SafeError, AuthError, hosts } from './security.ts'

export const endpoints = {
  login:'https://passport2.chaoxing.com/fanyalogin',
  base:'https://i.chaoxing.com/base',
  courses:'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courselistdata',
  middle:'https://mooc1.chaoxing.com/visit/stucoursemiddle',
  homework:'https://mooc1.chaoxing.com/mooc2/work/list',
  chapters:'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse',
  materials:'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist',
  download:'https://mooc1.chaoxing.com/coursedata/downloadData',
  grades:'https://stat2-ans.chaoxing.com/stat2/overall-score/stu-score',
  mistakes:'https://mooc2-ans.chaoxing.com/mooc2-ans/wrongque/page',
  wrongList:'https://mooc2-ans.chaoxing.com/mooc2-ans/wrongque/data',
  schedule:'https://kb.chaoxing.com/pc/curriculum/getMyLessons',
  exams:'https://mooc1-api.chaoxing.com/exam-ans/exam/test/examcode/examlist',
  notices:'https://notice.chaoxing.com/pc/notice/getNoticeList'
} as const
type Route = keyof typeof endpoints | 'detail'
const workPage='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork'
type ViewGuard=(url:URL,entering:boolean)=>void
const allowed: Partial<Record<Route,string[]>> = {
  middle:[endpoints.middle, 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu'],
  detail:['/mooc-ans/mooc2/work/task','/mooc2/work/task','/mooc-ans/mooc2/work/preview','/mooc-ans/mooc2/work/view']
    .map(path => 'https://mooc1.chaoxing.com' + path)
}
export type Params = Record<string,string>
type Reply = {status:number, body:string, location?:string, cookies?:string[]}
export type Transport = (url:URL, headers:Params, body?:string) => Promise<Reply>
export class StopScan extends SafeError {}

function checkAddress(url:URL) {
  const key = url.origin + url.pathname
  if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.port || url.username ||
      url.password || url.hash || url.href.length > 16384) throw new SafeError('拒绝非授权地址')
  if (key === 'https://passport2.chaoxing.com/login') throw new AuthError()
  if (/\/antispiderShowVerify\.ac$/i.test(url.pathname))
    throw new StopScan('学习通要求人工验证，本轮已停止。请在学习通完成验证后再查询。')
  return key
}

export function check(route:Route, url:URL) {
  const key=checkAddress(url)
  if (route === 'detail' && key === workPage)
    throw new SafeError('需进入作答页，已跳过')
  const paths = allowed[route] ?? (route === 'detail' ? [] : [endpoints[route]])
  if (!paths.includes(key))
    throw new SafeError('拒绝非授权路径')
}

const send: Transport = (url,headers,body) => new Promise((resolve,reject) => {
  const req = request(url, {
    method: body === undefined ? 'GET' : 'POST', headers, rejectUnauthorized:true,
    signal: AbortSignal.timeout(15000)
  }, res => {
    const chunks: Buffer[] = []
    let size = 0
    res.on('error', reject)
    res.on('data', (part:Buffer) => {
      size += part.length
      if (size > 5*1024*1024) res.destroy(new SafeError('学习通响应过大'))
      else chunks.push(part)
    })
    res.on('end', () => resolve({
      status:res.statusCode ?? 0, body:Buffer.concat(chunks).toString('utf8'),
      location:res.headers.location, cookies:res.headers['set-cookie']
    }))
  })
  req.on('error', reject)
  req.end(body)
})

export class School {
  readonly cache:StudyCache
  readonly jar:CookieJar
  private readonly transport:Transport
  private readonly until = Date.now() + 200_000
  constructor(jar:CookieJar, transport:Transport=send,cache=new StudyCache()) {
    this.cache=cache
    this.jar = jar
    this.transport = transport
  }

  async read(route: Exclude<Route,'detail'>, params:Params = {}) {
    const url = new URL(endpoints[route])
    const encoded = new URLSearchParams(params).toString()
    if (route === 'login' || route === 'schedule' || route === 'notices' || route === 'wrongList')
      return this.exchange(route,url,encoded)
    url.search = encoded
    return this.exchange(route,url)
  }

  async detail(link:string) {
    if (!link || /[\\\x00-\x20]/.test(link)) throw new SafeError('详情链接不可用')
    return this.exchange('detail',new URL(link))
  }

  // 仅显式查看工具使用。保留原详情和批量查询的逐跳限制，不执行页面脚本或表单。
  async viewWork(link:string,guard:ViewGuard) {
    if (!link || /[\\\x00-\x20]/.test(link)) throw new SafeError('作业链接不可用。')
    return this.exchange('detail',new URL(link),undefined,guard)
  }

  private async exchange(route:Route, url:URL, body?:string,guard?:ViewGuard):Promise<string> {
    let entered=false
    for (let hop=0; hop<5; hop++) {
      const entering=!!guard && route==='detail' && body===undefined && checkAddress(url)===workPage
      if (!entering) check(route,url)
      if (entered) throw new SafeError('作答页再次跳转，已停止。请在学习通核对状态。')
      guard?.(url,entering)
      entered=entering
      if (Date.now() > this.until) throw new StopScan('本轮查询超时，请缩小课程范围。')
      const headers:Params = {
        'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36',
        'Accept-Encoding':'identity'
      }
      if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded'
      const cookie = this.jar.getCookieStringSync(url.href)
      if (cookie) headers.Cookie = cookie
      const response = await this.transport(url,headers,body)
      for (const value of response.cookies ?? [])
        this.jar.setCookieSync(value,url.href,{ignoreError:true})
      if ([301,302,303,307,308].includes(response.status)) {
        if (!response.location || body !== undefined) throw new SafeError('拒绝转发 POST 或异常跳转')
        url = new URL(response.location,url)
        if (route==='download') {
          if (/\/antispiderShowVerify\.ac$/i.test(url.pathname)) throw new StopScan('下载要求人工验证，已停止。')
          if (response.status!==302) throw new SafeError('下载跳转异常。')
          return url.href
        }
        continue
      }
      if (response.status === 401) throw new AuthError()
      if (response.status === 429 || response.status === 403)
        throw new StopScan('平台限制访问，本轮已停止。请稍后核对。')
      if (/访问过于频繁|9010.{0,80}验证码|<title[^>]*>\s*(?:安全验证|访问验证)/i.test(response.body))
        throw new StopScan('学习通要求验证或暂时限制访问，本轮已停止。')
      if (route==='detail' || route==='homework') {
        if (workVerification(parseDocument(response.body),route==='detail')) throw new StopScan('学习通要求人工验证，已停止。')
      } else if (/请完成(?:人机)?验证/.test(response.body))
        throw new StopScan('学习通要求验证或暂时限制访问，本轮已停止。')
      if (response.status !== 200) throw new SafeError('学习通 HTTP ' + response.status)
      if (route !== 'login' && /<title[^>]*>\s*(?:用户登录|登录|超星登录)/i.test(response.body))
        throw new AuthError()
      if (route==='download') throw new SafeError('未获得下载许可，已停止。')
      return response.body
    }
    throw new SafeError('跳转次数过多')
  }
}
