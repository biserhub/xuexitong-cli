import { createHash, randomUUID } from 'node:crypto'
import { request } from 'node:https'
import { setTimeout as pause } from 'node:timers/promises'
import { lstat, mkdir, open, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, extname } from 'node:path'
import { parseDocument } from 'htmlparser2'
import { clean, css, elements, text, type Course } from './parse.ts'
import { AuthError, SafeError, message } from './security.ts'
import { StopScan, type School } from './http.ts'

export const reference=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24)
const formats:Record<string,string>={
  '.pdf':'255044462d','.ppt':'d0cf11e0a1b11ae1','.doc':'d0cf11e0a1b11ae1','.xls':'d0cf11e0a1b11ae1',
  '.pptx':'504b0304','.docx':'504b0304','.xlsx':'504b0304','.zip':'504b0304',
  '.png':'89504e470d0a1a0a','.jpg':'ffd8ff','.jpeg':'ffd8ff'
}
export function materials(html:string,course:Course) {
  const doc=parseDocument(html)
  const ns=elements(doc)
  const rows=ns.filter(n=>css(n,'dataBody_td'))
  if (!rows.length && !/暂无(?:课程)?资料|暂无文件|暂无数据|文件夹为空/.test(text(doc)))
    throw new SafeError('资料列表无法核实。')
  const pages=Number(ns.find(n=>n.attribs.id==='totalPages')?.attribs.value ?? NaN)
  const items=rows.map(row=>{
    const parts=elements(row)
    const call=parts.find(n=>n.name==='dt'&&n.attribs.onclick?.includes('toOpen'))?.attribs.onclick || ''
    // 仅读取固定格式的位置参数，绝不执行网页脚本。
    const m=call.match(/^\s*toOpen\(\s*'([^']*)',\s*'([^']*)',\s*(\d+),\s*'[^']*',\s*'[^']*',\s*'[^']*',\s*[^,]+,\s*[^,]+,\s*'[^']*',\s*'([^']*)'/)
    if (!m) throw new SafeError('资料条目格式变化，无法确认文件。')
    const [,encoded,type,id,enc]=m
    let raw:string
    try { raw=decodeURIComponent(encoded) } catch { throw new SafeError('资料名称编码无效。') }
    const folder=type==='afolder'
    const fileExt=extname(raw).toLowerCase()
    const download=parts.find(n=>css(n,'operate_down'))
    const permitted=!!download && !css(row,'dataBody_disabled') &&
      !elements(download).some(n=>n.attribs.disabled!==undefined || n.attribs.hidden!==undefined ||
        /disabled|hide|hidden/i.test(n.attribs.class||'') || /display\s*:\s*none/i.test(n.attribs.style||''))
    const size=parts.find(n=>css(n,'dataBody_size_stu'))
    const updated=parts.find(n=>css(n,'dataBody_time_stu'))
    const name=clean(raw,220)
    return {id,enc,fileExt,public:{
      name,ref:reference(course.courseid,course.clazzid,id,raw),kind:folder?'folder':'file',
      size:size ? clean(text(size),32) : '',updated:updated ? clean(text(updated),40) : '',
      downloadable:!folder && permitted && Object.hasOwn(formats,fileExt)
    }}
  })
  return {items,pages:Number.isSafeInteger(pages)&&pages>=0 ? pages : null}
}

function resolveItem(list:ReturnType<typeof materials>,ref:string) {
  const match=list.items.filter(i=>i.public.ref===ref)
  if (match.length!==1) throw new SafeError('资料已变化或不属于该目录，请重新列出资料。')
  return match[0]
}

async function readDirectory(s:School,c:Course,folder?:ReturnType<typeof materials>['items'][number]) {
  const {courseid,clazzid,cpi}=c
  const params={courseid,clazzid,cpi,ut:'s'}
  if (!folder) return materials(await s.read('materials',params),c)
  if (folder.public.kind!=='folder'||!folder.enc) throw new SafeError('未获得此目录的入口。')
  return materials(await s.read('materials',{...params,dataId:folder.id,enc:folder.enc}),c)
}

export async function folderList(s:School,c:Course,folders:string[]) {
  let list=await readDirectory(s,c)
  for (const ref of folders) {
    list=await readDirectory(s,c,resolveItem(list,ref))
  }
  return list
}

export async function findMaterials(s:School,c:Course,keyword:string,depth:number) {
  type Entry={folder?:ReturnType<typeof materials>['items'][number],folders:string[],path:string[]}
  const queue:Entry[]=[{folders:[],path:[]}]
  const visited=new Set<string>()
  const items=[]
  const errors=[]
  let checked=0, partial=false, stopped:string|null=null
  while (queue.length && checked+errors.length<12 && items.length<80) {
    if (checked+errors.length) await pause(500)
    const {folder,folders,path}=queue.shift()!
    try {
      const list=await readDirectory(s,c,folder)
      checked++
      if (list.pages!==1) partial=true
      for (const child of list.items) {
        const row=child.public
        if (row.name.toLowerCase().includes(keyword.toLowerCase())) {
          if (items.length>=80) { partial=true;break }
          items.push({...row,folders,path})
        }
        if (row.kind!=='folder' || visited.has(child.id)) continue
        if (folders.length>=depth) { partial=true;continue }
        visited.add(child.id)
        queue.push({folder:child,folders:[...folders,row.ref],path:[...path,row.name]})
      }
    } catch(e) {
      if (e instanceof AuthError || e instanceof StopScan) {stopped=message(e);break}
      errors.push({path,reason:message(e)})
    }
  }
  return {course:c.name,items,checked,errors,stopped,complete:!partial&&!queue.length&&!stopped&&!errors.length}
}

export function checkFileUrl(url:URL) {
  if (url.origin!=='https://d0.cldisk.com' || url.username || url.password || url.hash ||
      url.href.length>16384 || !/^\/download\/[a-zA-Z0-9_-]+$/.test(url.pathname))
    throw new SafeError('文件地址不在允许范围内。')
}

const maxBytes=100*1024*1024
// CDN 独立连接，不带 Cookie。题图只允许同一图片在指定静态域间永久迁移一次。
export function checkPicture(url:URL) {
  // star3 将图片编号放在尺寸后面，star4 则将编号置于尺寸前面。
  const id=url.pathname.match(/^\/star\d?\/(?:origin|original|[0-9]+(?:_[0-9]+)?)\/([a-zA-Z0-9_-]{8,128})(?:\.(?:jpg|jpeg|png))?$/i)?.[1] ??
    url.pathname.match(/^\/star4\/([a-f0-9]{32})\/(?:origin|original|[0-9]+(?:_[0-9]+)?)(?:\.(?:jpg|jpeg|png))?$/i)?.[1]
  if (!['https://p.ananas.chaoxing.com','https://p.chaoxing.com','https://image.chaoxing.com'].includes(url.origin) ||
      url.username || url.password || url.hash || url.href.length>4096 || !id)
    throw new SafeError('题图地址不在允许范围内。')
  return id
}

// 只返回固定类别，不将带签名的地址、响应正文或任意响应头交给客户端。
export function fileProblem(status:number|undefined,h:import('node:http').IncomingHttpHeaders,picture:boolean) {
  if (status===403 || status===429) return '平台限制文件访问（HTTP '+status+'），已停止。'
  if (status && status>=300 && status<400) {
    if (/antispiderShowVerify\.ac|captcha/i.test(h.location||'')) return '文件请求需要人工验证，已停止。'
    return '文件服务返回跳转（HTTP '+status+'），未跟随。'
  }
  if (status!==200) return '文件服务响应异常（HTTP '+(status??'未知')+'），已停止。'
  const mime=(h['content-type']??'').split(';')[0].trim().toLowerCase()
  if (/html|json|xml\b/.test(mime)) return '文件服务返回网页或提示信息，请在学习通核实是否需要验证。'
  if (h['content-encoding'] && h['content-encoding'].toLowerCase()!=='identity')
    return '文件响应使用了不支持的内容编码，已停止。'
  if (Number(h['content-length'])>(picture ? 3*1024*1024 : maxBytes))
    return picture ? '题图超过 3 MiB，已停止。' : '文件超过 100 MiB，已停止。'
  // 部分静态资源仅声明二进制类型，仍须由题图读取器核实文件头和完整性。
  if (picture && !/^(?:image\/(?:png|x-png|jpeg|jpg|pjpeg)|application\/octet-stream|binary\/octet-stream)$/.test(mime))
    return '题图响应格式不受支持，仅支持 PNG 或 JPEG，已停止。'
  return null
}

function requestFile(url:URL,picture:boolean,signal:AbortSignal) {
  return new Promise<import('node:http').IncomingMessage>((resolve,reject)=>{
    const req=request(url,{signal,
      headers:{Referer:picture?'https://mooc1.chaoxing.com/':'https://pan-yz.chaoxing.com/',
        ...(picture ? {Accept:'image/png,image/jpeg'} : {}),'Accept-Encoding':'identity'}},resolve)
    req.on('error',reject)
    req.end()
  })
}

export async function fetchFile(url:URL,picture=false,send=requestFile) {
  const imageId=picture ? checkPicture(url) : checkFileUrl(url)
  const signal=AbortSignal.timeout(90000)
  let res=await send(url,picture,signal)
  if (picture && res.statusCode===301 && res.headers.location) {
    res.destroy()
    const location=res.headers.location
    if (/antispiderShowVerify\.ac|captcha/i.test(location)) throw new StopScan('文件请求需要人工验证，已停止。')
    const next=URL.parse(location,url)
    if (!next || next.href===url.href) throw new StopScan('题图跳转地址无效或重复，已停止。')
    if (checkPicture(next)!==imageId) throw new StopScan('题图跳转与原图不符，已停止。')
    res=await send(next,true,signal)
  }
  const problem=fileProblem(res.statusCode,res.headers,picture)
  if (problem) {
    res.destroy()
    throw new StopScan(problem)
  }
  return res
}

export async function saveDocument(root:string,name:string,ext:string,stream:AsyncIterable<Buffer>,expected?:number) {
  if (!Object.hasOwn(formats,ext)) throw new SafeError('不支持这种文件类型。')
  const dir=join(root,'Xuexitong')
  for (const path of [root,dir]) {
    await mkdir(path,{recursive:true})
    const stat=await lstat(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new SafeError('下载目录不允许为链接。')
  }
  const base=name.slice(0,100).replace(/[^\p{L}\p{N}_ -]/gu,'_').trim()
  const path=join(dir,'XXT-'+base+'-'+randomUUID().slice(0,12)+ext)
  const file=await open(path,'wx',0o600)
  let bytes=0, header=Buffer.alloc(0)
  const hash=createHash('sha256')
  try {
    try {
      if (process.platform==='win32') await writeFile(path+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n',{flag:'wx'})
      for await (const chunk of stream) {
        bytes+=chunk.length
        if (bytes>maxBytes) throw new SafeError('文件超过 100 MiB。')
        if (header.length<8) {
          header=Buffer.concat([header,chunk.subarray(0,8-header.length)])
          if (header.length===8 && !header.toString('hex').startsWith(formats[ext]))
            throw new SafeError('文件类型与资料名称不符。')
        }
        hash.update(chunk)
        await file.writeFile(chunk)
      }
      if (bytes<8 || (expected!==undefined && bytes!==expected)) throw new SafeError('文件不完整。')
    } finally { await file.close() }
  } catch(e) {
    await unlink(path)
    throw e
  }
  return {path,bytes,sha256:hash.digest('hex')}
}

export async function download(s:School,c:Course,folders:string[],ref:string) {
  const item=resolveItem(await folderList(s,c,folders),ref)
  if (!item.public.downloadable) throw new SafeError('资料不允许下载或格式不支持。')
  const url=new URL(await s.read('download',{dataId:item.id,classId:c.clazzid,cpi:c.cpi,courseId:c.courseid,ut:'s'}))
  const response=await fetchFile(url)
  try {
    const length=response.headers['content-length']
    const name=item.public.name
    return {name,...await saveDocument(join(homedir(),'Downloads'),name.slice(0,-item.fileExt.length),
      item.fileExt,response,length ? Number(length):undefined)}
  } finally { response.destroy() }
}
