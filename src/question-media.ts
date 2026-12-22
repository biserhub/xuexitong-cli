import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import type { Element } from 'domhandler'
import { clean, css, text } from './parse.ts'
import { checkFileUrl, checkPicture, fetchFile, saveDocument } from './materials.ts'
import { SafeError } from './security.ts'

// MCP 只把经过校验的内存图片作为图像块返回。JSON、缓存中均不包含原始地址和图片数据。
export const pictures=Symbol('pictures')
type Picture={type:'image',data:string,mimeType:string}
export function imageBlocks(result:unknown):Picture[] {
  return result && typeof result==='object' && pictures in result && Array.isArray(result[pictures])
    ? result[pictures] : []
}
type Resource={question:number,kind:'image'|'attachment',name:string,available:boolean,
  path?:string,bytes?:number,imageIndex?:number,reason?:string}
const MiB=1024*1024
const supported=['.pdf','.docx','.doc','.pptx','.ppt','.xlsx','.xls','.zip','.png','.jpg','.jpeg']

function address(value:string,image:boolean) {
  try {
    const url=new URL(value.startsWith('//') ? 'https:'+value : value)
    if (image) checkPicture(url)
    else checkFileUrl(url)
    return url
  } catch {return null}
}

async function limited(stream:AsyncIterable<Buffer>,max:number) {
  const chunks:Buffer[]=[]
  let bytes=0
  for await (const chunk of stream) {
    bytes+=chunk.length
    if (bytes>max) throw new SafeError('题图或附件超出查看限额，已停止。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function resources(nodes:Map<Element,number>,opts:{include_images:boolean,download_attachments:boolean,memoryOnly?:boolean},
  root=join(homedir(),'Downloads'),fetch=fetchFile) {
  const files:Resource[]=[],images:Picture[]=[]
  let total=0,imageBytes=0,attempts=0
  for (const [node,question] of nodes) {
    const a=node.attribs
    const image=node.name==='img'
    const link=node.name==='a'
    const name=clean(image ? a.alt : a.filename || a.download || a.title || text(node),120)
    const ext=extname(name).toLowerCase()
    if (!image && !link && !css(node,'attach-iframe')) continue
    if (link && !supported.includes(ext) && !a.download) continue
    const row:Resource={question,kind:image?'image':'attachment',name,available:false}
    files.push(row)
    const src=image ? a['data-original'] || a['data-src'] || a.src || '' : a.href || ''
    // 不执行 iframe、onclick 或通过 objectid 拼接下载链接。
    const inline=image && /^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/i.test(src)
    const url=inline ? null : address(src,image)
    if ((!url && !inline) || (!image && (!link || !supported.includes(ext))) ||
        a.disabled!==undefined || a['aria-disabled']==='true' || css(node,'disabled')) {
      row.reason='没有受支持的图片或文件直链'
      continue
    }
    row.available=true
    if (image ? !opts.include_images : !opts.download_attachments) continue
    const max=Math.min(32*MiB-total,image ? Math.min(3*MiB,6*MiB-imageBytes) : 20*MiB)
    if (++attempts>12 || max<=0) {row.reason='已达到单次查看限额';continue}
    let data:Buffer
    if (inline) {
      data=Buffer.from(src.slice(src.indexOf(',')+1),'base64')
      if (data.length>max) {row.reason='内嵌图片过大';continue}
    } else {
      const stream=await fetch(url!,image)
      try {
        data=await limited(stream,max)
        const length=stream.headers['content-length']
        if (length && Number(length)!==data.length) throw new SafeError('文件不完整，已停止。')
      } finally {stream.destroy()}
    }
    total+=data.length
    let suffix=ext
    if (image) {
      imageBytes+=data.length
      const prefix=data.subarray(0,8).toString('hex')
      if (prefix==='89504e470d0a1a0a' && data.length>=45 &&
          data.toString('ascii',12,16)==='IHDR' && data.subarray(-12).toString('hex')==='0000000049454e44ae426082')
        suffix='.png'
      else if (prefix.startsWith('ffd8ff') && data.length>=12 && data.readUInt16BE(data.length-2)===0xffd9)
        suffix='.jpg'
      else throw new SafeError('题图格式不受支持或文件不完整，已停止。')
    }
    if (!opts.memoryOnly) {
      const saved=await saveDocument(root,image ? '题'+question+'-图'+(images.length+1) : name.slice(0,-ext.length),
        suffix,(async function*(){yield data})(),data.length)
      row.path=saved.path
    }
    row.bytes=data.length
    if (image) {
      images.push({type:'image',mimeType:suffix==='.png'?'image/png':'image/jpeg',data:data.toString('base64')})
      row.imageIndex=images.length
    }
  }
  return {files,[pictures]:images}
}
