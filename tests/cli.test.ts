import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command, UsageError } from '../src/cli.ts'
import { submissionTools } from '../src/submission.ts'

const opts=['--course','课程 1','--index','2','--title','测试 作业','--file','作业 2.pdf','--source','desktop']
const data={course:'课程 1',index:2,title:'测试 作业',file:'作业 2.pdf',source:'desktop'}
const preview='prepare_homework_submission',submit='submit_homework'

test('CLI 只在显式提交时串联预览与上传，兼容 MCP 原参数和查询命令',()=>{
  const id=randomUUID()
  assert.deepEqual(command(['prepare',...opts]),{name:preview,input:data,direct:false})
  assert.deepEqual(command(['call',preview,JSON.stringify(data)]),command(['prepare',...opts]))
  assert.deepEqual(command(['submit',...opts]),{name:preview,input:data,direct:true})
  assert.deepEqual(command(['submit',JSON.stringify(data)]),command(['submit',...opts]))
  assert.deepEqual(command(['submit','--preview-id',id]),{name:submit,input:{preview_id:id},direct:false})
  assert.deepEqual(command(['call',submit,JSON.stringify({preview_id:id})]),command(['submit','--preview-id',id]))
  assert.deepEqual(command(['query','list_courses']),{name:'list_courses',input:{},direct:false})
  assert.deepEqual(command(['query','list_homework','{"course":"示例"}']).input,{course:'示例'})
  for (const args of [['query',preview],['query',submit],['submit',...opts,'--file','第二份.pdf'],
    ['submit','--confirm'],['prepare','--index','2.4'],['call',submit,'[]'],['submit','bad JSON']])
    assert.throws(()=>command(args),UsageError)
  const mixed=command(['submit',...opts,'--preview-id',id])
  assert.equal(submissionTools.submit_homework.schema.safeParse(mixed.input).success,false)
})

test('真实 CLI 进程可离线查看帮助，错误脱敏，隔离环境禁止准备和提交',()=>{
  const run=(...args:string[])=>spawnSync(process.execPath,['src/main.ts',...args],{
    encoding:'utf8',timeout:15000,env:{...process.env,LOCALAPPDATA:join(tmpdir(),'#!sandbox.cli',randomUUID())}
  })
  const help=run('--help')
  assert.equal(help.status,0)
  assert.match(help.stdout,/submit/)
  const schema=run('tools',submit)
  assert.equal(schema.status,0)
  assert.equal(JSON.parse(schema.stdout).annotations.destructiveHint,true)
  for (const args of [['query',submit],['submit',...opts,'--file','private.pdf'],['submit','{"confirm":true}']]) {
    const res=run(...args,'--json')
    assert.equal(res.status,2)
    assert.equal(JSON.parse(res.stderr).code,2)
    assert.doesNotMatch(res.stderr,/private\.pdf/)
  }
  if (process.platform==='win32') {
    for (const args of [['prepare',...opts],['submit',...opts],['submit','--preview-id',randomUUID()]]) {
      const res=run(...args,'--json')
      assert.equal(res.status,1)
      assert.match(JSON.parse(res.stderr).error,/隔离环境/)
    }
  }
})
