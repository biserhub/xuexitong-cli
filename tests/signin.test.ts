import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { maskedPrompt } from '../src/signin.ts'

test('登录数字有星号反馈，退格同步，密码大小写和数字原样保留，不输出明文',async t=>{
  const input=new PassThrough(), output=new PassThrough()
  let display=''
  output.on('data',chunk=>{display+=chunk.toString()})
  const prompt=maskedPrompt(input,output)
  t.after(prompt.close)
  const phone=prompt.ask('手机号：')
  input.write('123')
  assert.equal(display,'手机号：***')
  input.write('\x7f')
  assert.equal(display,'手机号：***\b \b')
  input.write('45\r')
  assert.equal(await phone,'1245')
  assert.equal(display,'手机号：***\b \b**\n')
  const pass=prompt.ask('密码：')
  input.write('Ab01!９\r')
  assert.equal(await pass,'Ab01!９')
  assert.match(display,/密码：\*{6}\n$/)
  assert.doesNotMatch(display,/[A-Za-z0-9９!]/)
})

test('取消输入时不泄露输入内容，长输入只限制星号数量',async t=>{
  const input=new PassThrough(), output=new PassThrough()
  const prompt=maskedPrompt(input,output)
  t.after(prompt.close)
  const long=prompt.ask('>')
  input.write('7'.repeat(60)+'\r')
  assert.equal(await long,'7'.repeat(60))
  assert.equal(output.read().toString(),'>'+'*'.repeat(40)+'\n')
  const cancelled=prompt.ask('>')
  input.write('89\x03')
  await assert.rejects(cancelled,/已取消/)
  assert.doesNotMatch(output.read().toString(),/[89]/)
})
