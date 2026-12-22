import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join,resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { CookieJar } from 'tough-cookie'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { School, endpoints } from '../src/http.ts'
import { loadSession, saveSession, records, restore, message } from '../src/security.ts'
import { signIn } from '../src/signin.ts'
import { withLock } from '../src/cache.ts'

const base = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/'
const task = base+'task?enc=fake'
function jar() {
  const j = new CookieJar()
  j.setCookieSync('id=sample-ticket; Secure; Path=/; HttpOnly',endpoints.base)
  j.setCookieSync('id=limited; Secure; Domain=.chaoxing.com; Path=/test; Max-Age=120',endpoints.base)
  return j
}

test('同名、主机限定、路径、HTTPS 和过期规则可往返',()=>{
  const rows = records(jar())
  const j = restore([...rows, {...rows[0],name:'expired',expires:1},
    {...rows[0],name:'other',domain:'example.org'}])
  assert.equal(j.getCookieStringSync('https://i.chaoxing.com/test'),'id=limited; id=sample-ticket')
  assert.equal(j.getCookieStringSync('https://mooc1.chaoxing.com/test'),'id=limited')
  assert.equal(j.getCookieStringSync('https://example.org/'),'')
  assert.equal(j.getCookieStringSync('https://other.i.chaoxing.com/'),'')
  assert.equal(j.getCookieStringSync('http://i.chaoxing.com/test'),'')
  assert.throws(()=>restore([{...rows[0],domain:''}]))
  assert.throws(()=>restore({id:'old-plaintext'}))
})

test('隔离目录缺少缓存锁目录或会话均不误报登录失效，不泄露路径',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dot-isolation-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'#!sandbox.private','XuexitongReadonly','session.dpapi')
  for (const call of [()=>loadSession(path),()=>withLock(async()=>true,path)]) {
    await assert.rejects(call,err=>{
      assert.match(message(err),/隔离/)
      assert.doesNotMatch(message(err),/private|signin|会话失效/)
      return true
    })
  }
})

test('Windows DPAPI 往返、损坏密文拒绝加载',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dot-verify-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'session.dpapi')
  await saveSession(jar(),path)
  assert.equal((await readFile(path)).includes('sample-ticket'),false)
  assert.equal((await loadSession(path)).getCookieStringSync(endpoints.base),'id=sample-ticket')
  await writeFile(path,'bad')
  await assert.rejects(loadSession(path))
})

test('禁止任意主机、明文 HTTP、额外端口、用户信息和作答路径',async()=>{
  let requests = 0
  const s=new School(jar(),async()=>{requests++;return {status:200,body:''}})
  for (const bad of [task.replace('https:','http:'),task.replace('.com/','.com.evil.invalid/'),
    task.replace('.com/','.com:9999/'),task.replace('mooc1','user@mooc1'),base+'dowork',
    base+'task%2f..%2fdowork',base+'submit',endpoints.base,'file:///bad','https://127.0.0.1/'])
    await assert.rejects(s.detail(bad))
  assert.equal(requests,0)
})

test('预览二次跳转也检查，禁止将 Cookie 发送到作答页或外站',async()=>{
  for (const target of [base+'dowork','https://example.org/',endpoints.login]) {
    const seen:string[]=[]
    const s = new School(jar(), async u=>{
      seen.push(u.href)
      return {status:302,body:'',location:seen.length===1 ? base+'preview' : target}
    })
    await assert.rejects(s.detail(task))
    assert.deepEqual(seen,[task,base+'preview'])
  }
})

test('每跳重算 Cookie，不向课程跳转目标继承主机 Cookie',async()=>{
  const j=jar()
  j.setCookieSync('only=here; Secure; Path=/',endpoints.middle)
  const sent:string[]=[]
  const s=new School(j,async(_url,h)=>{
    sent.push(h.Cookie ?? '')
    if (sent.length===1) return {status:302,body:'',location:'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu'}
    return {status:200,body:'ok'}
  })
  assert.equal(await s.read('middle'),'ok')
  assert.deepEqual(sent,['only=here',''])
})

test('登录只向固定端点提交一次，不重发 POST 或泄露服务端内容',async()=>{
  let hits=0
  const s=new School(new CookieJar(),async(url,_headers,body)=>{
    hits++
    assert.equal(url.href,endpoints.login)
    assert.ok(body && !body.includes('not-a-real-password') && !body.includes('dummy-phone'))
    return {status:307,location:endpoints.base,body:'private-data'}
  })
  await assert.rejects(signIn(s,'dummy-phone','not-a-real-password'),/拒绝/)
  assert.equal(hits,1)
  assert.ok(!message(new Error('private-data')).includes('private-data'))
})

test('模拟登录可接收 Set-Cookie，失效时不自动重登', async()=>{
  let hits=0
  const s=new School(new CookieJar(),async(url,h)=>{
    hits++
    if(url.href===endpoints.login)
      return {status:200,body:'{"status":true}',cookies:['sid=example; Domain=.chaoxing.com; Secure; Path=/; HttpOnly']}
    assert.equal(h.Cookie,'sid=example')
    return {status:302,location:'https://passport2.chaoxing.com/login',body:''}
  })
  await signIn(s,'dummy','fake')
  await assert.rejects(s.read('base'),/未登录/)
  assert.equal(hits,2)
})

test('stdio 只列授权工具，拒绝未知工具、密码和任意 URL，缺失会话不会报零作业',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dot-stdio-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const client = new Client({name:'test',version:'1'})
  await client.connect(new StdioClientTransport({command:process.execPath,
    args:[resolve('src/main.ts'),'stdio'],cwd:dir,env:{LOCALAPPDATA:dir}}))
  try {
    const list = (await client.listTools()).tools
    const cli=spawnSync(process.execPath,['src/main.ts','tools'],{encoding:'utf8'})
    assert.equal(cli.status,0)
    assert.deepEqual(JSON.parse(cli.stdout),list)
    assert.deepEqual(list.map(t=>t.name).sort(),['list_courses','list_homework','get_homework_detail',
      'get_homework_deadlines','get_schedule','list_exams','list_notices','get_notice_detail',
      'list_mistakes','get_homework_questions','view_homework','get_grades','get_exam_scores','list_chapters',
      'get_learning_progress','list_materials','download_material','find_materials','get_semester',
      'prepare_homework_submission','submit_homework'].sort())
    for (const tool of list) {
      assert.equal(tool.annotations?.readOnlyHint,!['download_material','view_homework','prepare_homework_submission','submit_homework'].includes(tool.name))
      if (tool.name==='view_homework') assert.equal(tool.annotations.idempotentHint,false)
      assert.equal(tool.annotations?.destructiveHint,tool.name==='submit_homework')
      assert.equal(tool.inputSchema.additionalProperties,false)
      assert.doesNotMatch(JSON.stringify(tool.inputSchema),/passwor|save_dir|cookie|filename/i)
    }
    // 缺失会话用显式日期查询测试，默认摘要在隔离目录可能合法命中本机离线快照。
    for (const [name,args] of [['login',{}],['constructor',{}],['list_courses',{url:'fake'}],
      ['submit_homework',{confirm:true}],['prepare_homework_submission',{file:'../fake.pdf'}],
      ['view_homework',{course:'示例',title:'示例',index:1,submit:true}],
      ['get_homework_deadlines',{horizon_days:366}],['list_notices',{limit:-1}],['get_homework_deadlines',{include_deadlines:true}]] as const) {
      const r=await client.callTool({name,arguments:args})
      assert.equal(r.isError,true)
      assert.doesNotMatch(JSON.stringify(r),/fake|没有作业|assignments/)
    }
  } finally {await client.close()}
})

test('禁止管道提交凭据或注销',()=>{
  for(const action of ['signin','signout','clear-cache']){
    const r=spawnSync(process.execPath,['src/main.ts',action],{input:'sample-ticket\n',encoding:'utf8'})
    assert.notEqual(r.status,0)
    assert.match(r.stderr,/交互终端/)
    assert.doesNotMatch(r.stderr+r.stdout,/sample-ticket/)
  }
})
