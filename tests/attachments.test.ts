import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { findPdf, inbox, readPdf, stagePdf, verifiedPdf } from '../src/attachments.ts'
import { submissionTools } from '../src/submission.ts'

const file='通信原理 第三次作业.pdf'
const pdf=Buffer.from('%PDF-1.7\nABC\n%%EOF')
const edit=Buffer.from('%PDF-1.7\nXYZ\n%%EOF')
async function fixture(t:TestContext) {
  const home=await mkdtemp(join(await realpath(tmpdir()),'xxt-auto-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  for (const dir of ['Desktop','Downloads','Documents']) await mkdir(join(home,dir))
  return home
}

test('文档两层内精确匹配，保留原名与原件，重复预览复用相同副本',async t=>{
  const home=await fixture(t)
  const dir=join(home,'Documents','课程','通信原理')
  await mkdir(dir,{recursive:true})
  await writeFile(join(dir,file),pdf)
  await writeFile(join(dir,'通信原理 第三次作业 (1).pdf'),edit)
  const found=await findPdf({file:file.toUpperCase()},home)
  assert.ok(found.match)
  assert.equal(found.match.location,join('文档','课程','通信原理'))
  assert.equal(found.match.file,file)
  const original=await readPdf(file,found.dir)
  const staged=await stagePdf(found.match,original,home)
  assert.equal(staged.copied,true)
  assert.deepEqual(await readFile(join(dir,file)),pdf)
  assert.deepEqual(await readFile(join(home,staged.folder,file)),pdf)
  assert.equal((await stagePdf(found.match,original,home)).copied,false)
  assert.deepEqual((await findPdf({file},home)).match,found.match)
  const expected={...found.match,sha256:original.sha256}
  assert.deepEqual((await verifiedPdf(expected,home)).buffer,pdf)
  await writeFile(join(home,staged.folder,file),edit)
  await assert.rejects(verifiedPdf(expected,home),/副本已改变/)
  await assert.rejects(stagePdf(found.match,original,home),/未覆盖/)
  assert.deepEqual(await readFile(join(home,staged.folder,file)),edit)
  await rm(join(dir,file))
  await assert.rejects(findPdf({file},home),/没找到/)
})

test('同名只展示候选，不泄露绝对路径，显式指定位置或选择后才复制',async t=>{
  const home=await fixture(t)
  await mkdir(inbox(home))
  for (const dir of ['Desktop','Downloads']) await writeFile(join(home,dir,file),pdf)
  await writeFile(join(inbox(home),file),edit)
  const result=await findPdf({file},home)
  assert.ok(result.choices)
  assert.equal(result.choices.length,3)
  assert.equal(JSON.stringify(result).includes(JSON.stringify(home).slice(1,-1)),false)
  const choice=result.choices.find(c=>c.source==='downloads')!
  assert.deepEqual((await findPdf({file,selection:choice.selection},home)).match,choice)
  await assert.rejects(findPdf({file,source:'desktop',selection:choice.selection},home),/已改变/)
  const selected=await findPdf({file,source:'downloads'},home)
  assert.ok(selected.match)
  const staged=await stagePdf(selected.match,await readPdf(file,selected.dir),home)
  assert.deepEqual(await readFile(join(home,staged.folder,file)),pdf)
  assert.deepEqual(await readFile(join(inbox(home),file)),edit)
  const existing=await findPdf({file,source:'inbox'},home)
  assert.ok(existing.match)
  assert.equal((await stagePdf(existing.match,await readPdf(file,existing.dir),home)).copied,false)
  await writeFile(join(home,'Downloads',file),Buffer.concat([edit,Buffer.from('\n')]))
  await assert.rejects(findPdf({file,selection:choice.selection},home),/已改变/)
})

test('拒绝越界搜索、伪造来源、超大文件和硬链接',async t=>{
  const home=await fixture(t)
  const schema=submissionTools.prepare_homework_submission.schema
  const args={course:'示例',title:'作业',index:1,file}
  for (const bad of [{source:'C:\\'},{file:'../a.pdf'},{file:'*.pdf'},{selection:'..'},{path:'x'}])
    assert.equal(schema.safeParse({...args,...bad}).success,false)
  const dir=join(home,'Desktop','1','2','3')
  await mkdir(dir,{recursive:true})
  await writeFile(join(dir,file),pdf)
  await assert.rejects(findPdf({file},home),/没找到/)
  const path=join(home,'Desktop',file)
  await link(join(dir,file),path)
  await assert.rejects(findPdf({file},home),/链接/)
  await rm(path)
  await writeFile(path,pdf)
  await truncate(path,20*1024*1024+1)
  await assert.rejects(readPdf(file,join(home,'Desktop')),/20 MiB/)
})

test('不会通过目录链接搜文件或向重定向的待交目录写入',async t=>{
  const home=await fixture(t)
  const hidden=join(home,'outside')
  await mkdir(hidden)
  await writeFile(join(hidden,file),pdf)
  await symlink(hidden,join(home,'Desktop','linked'),'junction')
  await assert.rejects(findPdf({file},home),/没找到/)
  await writeFile(join(home,'Downloads',file),pdf)
  const found=await findPdf({file,source:'downloads'},home)
  assert.ok(found.match)
  await symlink(hidden,inbox(home),'junction')
  await assert.rejects(stagePdf(found.match,await readPdf(file,found.dir),home),/链接/)
  await assert.rejects(readFile(join(hidden,'自动复制')),{code:'ENOENT'})
})
