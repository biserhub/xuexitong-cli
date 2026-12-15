import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CookieJar } from 'tough-cookie'
import { endpoints, School } from '../src/http.ts'
import { checkFileUrl, download, findMaterials, folderList, materials, saveDocument } from '../src/materials.ts'
import { tools } from '../src/study.ts'

const c={courseid:'123',clazzid:'456',cpi:'789',name:'测试',teacher:'教师'}
const counts='<input id="totalPages" value="1">'
const row=(name:string,folder=false,button='operate_down')=>
  '<ul class="dataBody_td"><dt onclick="toOpen(\''+encodeURIComponent(name)+"','"+(folder?'afolder':'pdf')+
  "',123,'','','',0,1,'','private','')"+'"></dt><li class="'+button+'"></li></ul>'
const tree=counts+row('目录',true)
const doc=counts+row('课件.pdf')
const folder=materials(tree,c).items[0].public.ref
const ref=materials(doc,c).items[0].public.ref

test('目录逐级验证，只暴露不含签名的文件引用',async()=>{
  const s=new School(new CookieJar(),async u=>{
    assert.equal(u.origin+u.pathname,endpoints.materials)
    if (!u.searchParams.has('dataId')) return {status:200,body:tree}
    assert.equal(u.searchParams.get('enc'),'private')
    return {status:200,body:doc}
  })
  const v=await folderList(s,c,[folder])
  assert.equal(v.items[0].public.downloadable,true)
  assert.doesNotMatch(JSON.stringify(v.items[0].public),/private|dataId|cpi/)
  await assert.rejects(folderList(s,c,[ref]),/不属于/)
  const results=await findMaterials(s,c,'课件',1)
  assert.equal(results.complete,true)
  assert.deepEqual(results.items[0].folders,[folder])
  assert.equal(results.items[0].ref,ref)
  assert.equal((await findMaterials(s,c,'课件',0)).complete,false)
})
test('无下载按钮、被禁用、隐藏、文件类型不支持的条目不能下载',async()=>{
  for(const html of [row('课件.pdf',false,'preview'),row('课件.pdf',false,'operate_down disabled'),
    row('课件.pdf').replace('dataBody_td','dataBody_td dataBody_disabled'),row('课件.pdf.exe'),tree]) {
    const v=materials(html,c).items[0].public
    assert.equal(v.downloadable,false)
    const s=new School(new CookieJar(),async u=>{
      assert.equal(u.origin+u.pathname,endpoints.materials)
      return {status:200,body:html}
    })
    await assert.rejects(download(s,c,[],v.ref),/不允许下载/)
  }
  assert.throws(()=>materials('no access',c))
  assert.throws(()=>materials('<ul class="dataBody_td">?</ul>',c))
})
test('下载拒绝伪造引用、路径、签名、URL 和过深目录',()=>{
  const args={course:c.name,ref}
  assert.ok(tools.download_material.schema.safeParse(args).success)
  for (const extra of [{ref:'../'}, {url:'https://bad.invalid'}, {dataId:123}, {enc:'a'},
    {save_dir:'C:/'}, {filename:'bad'}, {folders:Array(7).fill(folder)}])
    assert.equal(tools.download_material.schema.safeParse({...args,...extra}).success,false)
})
test('跳转只接受独立文件域的 HTTPS 下载路径，验证和其他主机均停止',async()=>{
  checkFileUrl(new URL('https://d0.cldisk.com/download/abc?fn=1'))
  for (const target of ['http://d0.cldisk.com/download/abc','https://d0.cldisk.com.evil.invalid/download/abc',
    'https://d0.cldisk.com:8888/download/abc','https://d0.cldisk.com/download/a%2fb',
    'https://me@d0.cldisk.com/download/abc','https://d0.cldisk.com/admin','https://127.0.0.1/download/a',
    'https://mooc1.chaoxing.com/antispiderShowVerify.ac']) {
    const seen:string[]=[]
    const s=new School(new CookieJar(),async u=>{
      seen.push(u.origin+u.pathname)
      if (seen.length===1) return {status:200,body:doc}
      return {status:302,body:'',location:target}
    })
    await assert.rejects(download(s,c,[],ref),/验证|允许范围/)
    assert.deepEqual(seen,[endpoints.materials,endpoints.download])
  }
})
async function* stream(data:string) {
  yield Buffer.from(data.slice(0,3))
  yield Buffer.from(data.slice(3))
}
test('限定目录、来源标记、重复文件不覆盖，失败不留残片',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'materials-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const pdf='%PDF-1.5 content'
  const name='../../CON.exe:bad'
  const first=await saveDocument(dir,name,'.pdf',stream(pdf),pdf.length)
  const second=await saveDocument(dir,name,'.pdf',stream(pdf))
  assert.equal(dirname(first.path),join(dir,'Xuexitong'))
  assert.notEqual(first.path,second.path)
  assert.equal(first.sha256,second.sha256)
  assert.equal(await readFile(first.path,'utf8'),pdf)
  if (process.platform==='win32') assert.match(await readFile(first.path+':Zone.Identifier','utf8'),/ZoneId=3/)
  await assert.rejects(saveDocument(dir,name,'.pdf',stream(pdf),100))
  await assert.rejects(saveDocument(dir,name,'.pdf',stream('<html>login page</html>')))
  await assert.rejects(saveDocument(dir,name,'.exe',stream(pdf)))
  await assert.rejects(saveDocument(dir,name,'.pdf',stream('')))
  assert.equal((await readdir(dirname(first.path))).length,2)
})
test('拒绝链接或目录联接，不能把文件写到其他目录',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'linktest-'))
  const target=await mkdtemp(join(tmpdir(),'outside-'))
  t.after(async()=>{await rm(dir,{recursive:true,force:true});await rm(target,{recursive:true,force:true})})
  await symlink(target,join(dir,'Xuexitong'),'junction')
  await assert.rejects(saveDocument(dir,'a','.pdf',stream('%PDF-1.5 content')))
  assert.deepEqual(await readdir(target),[])
})
