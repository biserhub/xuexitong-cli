import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { z } from 'zod'
import { SafeError } from './security.ts'
import { digest } from './term.ts'

export const pdf=z.string().max(120).regex(/^[\p{L}\p{N}][\p{L}\p{N} _.,，、（）()【】《》\-]*\.pdf$/iu)
  .refine(x=>!/^(?:con|prn|aux|nul|com\d|lpt\d)[ .]/i.test(x))
const roots={desktop:'Desktop',downloads:'Downloads',documents:'Documents',inbox:'Documents/学习通待交'}
const labels={desktop:'桌面',downloads:'下载',documents:'文档',inbox:'待交目录'}
export const source=z.enum(['desktop','downloads','documents','inbox'])
export const ref=z.string().regex(/^[0-9a-f]{64}$/)
type Source=z.infer<typeof source>
type Request={file:string,source?:Source,selection?:string}
type Match={file:string,source:Source,location:string,selection:string,bytes:number}
export const inbox=(home=homedir())=>join(home,roots.inbox)
const maxBytes=20*1024*1024

export async function readPdf(name:string,dir=inbox()) {
  if (!pdf.safeParse(name).success) throw new SafeError('只接受简单 PDF 文件名，不接受路径。')
  const path=join(dir,name)
  try {
    const info=await lstat(path)
    if (!info.isFile() || info.nlink!==1 || info.size>maxBytes || info.size<10 ||
        await realpath(path)!==path || (await lstat(dir)).isSymbolicLink()) throw new Error()
    const handle=await open(path,'r')
    try {
      const stat=await handle.stat()
      if (stat.ino!==info.ino || stat.dev!==info.dev || stat.size!==info.size || stat.nlink!==1) throw new Error()
      const buffer=Buffer.alloc(info.size)
      if ((await handle.read(buffer)).bytesRead!==info.size || (await handle.stat()).size!==info.size ||
          !buffer.subarray(0,5).equals(Buffer.from('%PDF-')) || !buffer.subarray(-1024).includes('%%EOF')) throw new Error()
      return {file:{name,buffer,mimeType:'application/pdf'},bytes:buffer.length,
        sha256:createHash('sha256').update(buffer).digest('hex')}
    } finally {await handle.close()}
  } catch {throw new SafeError('请核对 PDF 文件名、大小（最多 20 MiB）及格式，不支持链接。')}
}

const unsafe=()=>new SafeError('目录或文件不安全，拒绝链接及重定向路径。')
async function directory(path:string,create=false) {
  if (create) {
    try {await mkdir(path,{mode:0o700})}
    catch(e) {if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw e}
  }
  const stat=await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(path)!==path) throw unsafe()
}

// 只匹配本人指定的完整名称。目录和文件名来自本机枚举，模型不能拼接路径。
type SearchResult={match:Match,dir:string,choices?:never}|{choices:Match[],match?:never}
export async function findPdf(request:Request,home=homedir()):Promise<SearchResult> {
  if (!pdf.safeParse(request.file).success) throw new SafeError('请指定一个完整的 PDF 文件名。')
  const matches:{match:Match,dir:string}[]=[]
  const locations=request.source ? [source.parse(request.source)] : source.options
  const name=request.file.toLowerCase()
  let count=0
  for (const key of locations) {
    const root=join(home,roots[key])
    const queue=[{dir:root,depth:0}]
    for (const {dir,depth} of queue) {
      if (++count>2000) throw new SafeError('目录过多，未查全。请限定来源位置。')
      let entries
      try {
        await directory(dir)
        entries=await readdir(dir,{withFileTypes:true})
      } catch(e) {
        if ((e as NodeJS.ErrnoException).code==='ENOENT' && depth===0) continue
        if (e instanceof SafeError) throw e
        throw new SafeError('来源目录无法完整读取，请指定可访问的位置。')
      }
      for (const item of entries) {
        const path=join(dir,item.name)
        if (key!=='inbox' && depth<2 && item.isDirectory() && !item.isSymbolicLink() &&
            path!==inbox(home) && !/^(?:\.|node_modules$|\$RECYCLE\.BIN$)/i.test(item.name) &&
            !/[\p{C}\p{Zl}\p{Zp}]/u.test(item.name)) queue.push({dir:path,depth:depth+1})
        if (item.name.toLowerCase()!==name) continue
        if (!item.isFile() || item.isSymbolicLink()) throw unsafe()
        const info=await lstat(path)
        if (!info.isFile() || info.nlink!==1 || await realpath(path)!==path) throw unsafe()
        const location=join(labels[key],relative(root,dir))
        const selection=digest(key,location,item.name,String(info.size),String(info.mtimeMs),String(info.ino))
        const found={match:{source:key,location,file:item.name,bytes:info.size,selection},dir}
        matches.push(found)
        if (matches.length>20) throw new SafeError('同名文件过多，请限定来源位置。')
        if (request.selection===selection) return found
      }
    }
  }
  if (request.selection) throw new SafeError('所选原文件已改变或不可用，请重新预览。')
  if (!matches.length) throw new SafeError('在指定范围没找到该 PDF，请核对文件名和位置。')
  if (matches.length>1) return {choices:matches.map(x=>x.match)}
  return matches[0]
}

type Read=Awaited<ReturnType<typeof readPdf>>
function folders(home:string,sha:string) {
  return [join(home,'Documents'),inbox(home),join(inbox(home),'自动复制'),join(inbox(home),'自动复制',ref.parse(sha))]
}

// 用内容摘要分目录，保持提交文件的原名，也不会把之前的自动副本当作新候选。
export async function stagePdf(match:Match,original:Read,home=homedir()) {
  const {sha256,file}=original
  if (match.source==='inbox') return {folder:relative(home,inbox(home)),copied:false}
  const dirs=folders(home,sha256)
  for (const dir of dirs) await directory(dir,true)
  const dir=dirs.at(-1)!
  const path=join(dir,file.name)
  let copied=false
  try {
    const handle=await open(path,'wx',0o600)
    try {
      if (process.platform==='win32') await writeFile(path+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n',{flag:'wx'})
      await handle.writeFile(file.buffer)
      copied=true
    } finally {await handle.close()}
  } catch(e) {
    if ((e as NodeJS.ErrnoException).code!=='EEXIST') throw new SafeError('无法安全复制到待交目录。')
  }
  if ((await readPdf(file.name,dir)).sha256!==sha256) throw new SafeError('待交副本内容不符，已停止，未覆盖。')
  return {folder:relative(home,dir),copied}
}

export async function verifiedPdf(expected:Match & {sha256:string},home=homedir()) {
  const found=await findPdf(expected,home)
  if (!found.match || found.match.location!==expected.location) throw new SafeError('文件来源已改变，未上传。')
  const original=await readPdf(expected.file,found.dir)
  if (original.sha256!==expected.sha256 || original.bytes!==expected.bytes) throw new SafeError('文件已改变，未上传。')
  if (expected.source==='inbox') return original.file
  const dirs=folders(home,expected.sha256)
  for (const dir of dirs) await directory(dir)
  const staged=await readPdf(expected.file,dirs.at(-1)!)
  if (staged.sha256!==expected.sha256) throw new SafeError('待交副本已改变，未上传。')
  return staged.file
}
