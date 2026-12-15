import test from 'node:test'
import assert from 'node:assert/strict'
import { CookieJar } from 'tough-cookie'
import { School, endpoints, type Transport } from '../src/http.ts'
import { chapters, questions, courseScore, workScore } from '../src/learning.ts'
import { exams } from '../src/parse.ts'
import { tools } from '../src/study.ts'

const ok=(body:string)=>({status:200,body})
const course='测试课'
const root='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/'
const task='<li data="'+root+'task?enc=secret" onclick="goTask(this)"><p class="overHidden2">任务</p><p class="status">已完成</p></li>'
const head='<div class="detailsHead">题量：1 满分：10.5<span class="resultNum">0 分</span></div>'
const content='<div class="questionLi"><h3 class="mark_name"><span class="qtContent">电路图<img src="secret"><br>求 x<sup>2</sup>'+
  '<script>secret</script><span hidden>secret</span></span></h3><div class="option-content">A. 1</div>'+
  '<div class="mark_answer">secret</div><div class="analysis">secret</div><span class="totalScore">0分</span></div>'
function fixture(handler:Transport) {
  return new School(new CookieJar(),async(u,h,b)=>{
    const key=u.origin+u.pathname
    if (key===endpoints.base) return ok('')
    if (key===endpoints.courses) return ok('<div class="course"><a href="/stucoursemiddle?courseid=2&clazzid=3&cpi=4"></a><span class="course-name">测试课</span></div>')
    if (key===endpoints.middle) return ok('<input id="workEnc" value="secret"><input id="enc" value="secret">/stat2/overall-score/stu-score')
    if (key===endpoints.homework) return ok(task+task.replace('已完成','未交'))
    return handler(u,h,b)
  })
}
test('题干与选项独立，图片占位，不输出答案、脚本或链接',async()=>{
  const result=questions(head+content,0,5,1)
  assert.equal(result.visible,1)
  assert.equal(result.items[0].media,1)
  assert.equal(result.items[0].score,0)
  assert.match(result.items[0].stem!,/求 x\^2/)
  assert.deepEqual(result.items[0].options,['A. 1'])
  assert.doesNotMatch(JSON.stringify(result),/secret/)
  assert.ok(result.warning)
  assert.equal(questions(content+content,0,1,2).nextOffset,1)
  assert.equal(questions(content+content,1,1,2).items[0].number,2)
  assert.ok(questions('不可用',0,5,1).warning)
  const r=await tools.get_homework_questions.run(fixture(async()=>ok(head+content)),{course,index:1})
  assert.match(JSON.stringify(r),/"fullScore":10.5/)
})
test('未交题目需要作答时禁止跟随，即使请求题干也不能进入',async()=>{
  let hits=0
  const s=fixture(async()=>{hits++;return {status:302,location:root+'dowork',body:''}})
  await assert.rejects(tools.get_homework_questions.run(s,{course,index:2}),/作答页/)
  assert.equal(hits,1)
})
test('已公布零分、未公布、满分、单题得分与综合成绩分别处理',async()=>{
  assert.equal(workScore(content),null)
  assert.equal(workScore(head),0)
  assert.equal(courseScore('<span>课程总评</span><em>85.5 分</em>'),85.5)
  assert.equal(courseScore('<span>班级平均分</span><em>90</em>'),null)
  assert.equal(courseScore('没有此页面访问权限'),null)
  let views=0
  const s=fixture(async u=>{
    if (u.pathname.endsWith('stu-score')) return ok('没有此页面访问权限')
    views++
    return ok(head+content)
  })
  const data=JSON.parse(JSON.stringify(await tools.get_grades.run(s,{course,include_overall:true})))
  assert.equal(views,1)
  assert.equal(data.overall,null)
  assert.equal(data.assignments[0].score,0)
  assert.equal(data.assignments[1].score,null)
  assert.equal(data.errors.length,1)
})
test('考试表含倒计时列时按表头映射，普通查询不附分数',()=>{
  const html='<tr>'+['编号','考试名称','考试时间','时长','考试倒计时','考试状态','作答状态','分数','考试方式','操作']
    .map(t=>'<th>'+t+'</th>').join('')+'</tr><tr class="dataTr">'+
    ['1','测验','时间','15','00:00','已结束','已交','89.5','线上','secret'].map(t=>'<td>'+t+'</td>').join('')+'</tr>'
  const item=exams(html,true)[0]
  assert.deepEqual([item.status,item.submission,item.score,item.mode],['已结束','已交',89.5,'线上'])
  assert.doesNotMatch(JSON.stringify(exams(html)),/89\.5|secret/)
  assert.equal(exams(html.replace('89.5','未公布'),true)[0].score,null)
})
test('章节总进度、目录、待完成、已完成、未知分别解析',async()=>{
  const row=(tag:string)=>'<div class="chapter_item" title="例题"><a class="clicktitle"><span class="catalog_sbar">1.1</span>例题</a>'+tag+'</div>'
  const html='已完成任务点: <span>2</span>/4<div class="chapter_item"><div class="catalog_num">1</div><a class="clicktitle">绪论</a></div>'+
    row('<i class="icon_yiwanc"></i>')+row('<span class="catalog_points_yi">2</span>')+row('')
  const v=chapters(html)
  assert.deepEqual(v.progress,{done:2,total:4,remaining:2})
  assert.deepEqual(v.rows.map(r=>'status' in r?r.status:r.title),['绪论','已完成','待完成','未知'])
  assert.throws(()=>chapters('未知页面'))
  const s=fixture(async u=>{
    assert.equal(u.origin+u.pathname,endpoints.chapters)
    return ok(html)
  })
  assert.match(JSON.stringify(await tools.list_chapters.run(s,{course,keyword:'例题',limit:1})),/"nextOffset":1/)
  assert.match(JSON.stringify(await tools.get_learning_progress.run(s,{})),/"verified":1/)
})
test('平台拒绝时保留中断标记，不把未查到的进度和成绩当成零',async()=>{
  const s=fixture(async()=>({status:403,body:'secret'}))
  for (const value of [await tools.get_grades.run(s,{course,include_overall:true}),await tools.get_learning_progress.run(s,{})]) {
    assert.match(JSON.stringify(value),/平台限制/)
    assert.doesNotMatch(JSON.stringify(value),/secret|分数为0/)
  }
})
test('通知详情只查列表，清除附件 URL、身份标识与脚本',async()=>{
  const s=fixture(async u=>{
    assert.equal(u.href,endpoints.notices)
    return ok(JSON.stringify({status:true,notices:{lastPage:true,list:[{title:'示例',uuid:'secret',
      content:'正文<script>secret</script>',attachment:JSON.stringify([{att_web:{title:'考试通知',url:'https://secret'}}])}]}}))
  })
  const {items}=JSON.parse(JSON.stringify(await tools.list_notices.run(s,{})))
  const v=JSON.stringify(await tools.get_notice_detail.run(s,{ref:items[0].ref}))
  assert.doesNotMatch(v,/secret|https:/)
  assert.match(v,/正文/)
  assert.match(v,/考试通知/)
})
test('只向错题数据接口发查询，缺失空列表标志时不能报空',async()=>{
  const s=fixture(async(u,_,body)=>{
    if (u.pathname.endsWith('/page')) return ok('<input id="stuId" value="100">')
    assert.equal(u.href,endpoints.wrongList)
    assert.equal(new URLSearchParams(body).get('keyWord'),'求解')
    return ok('<div class="empty-date">暂无</div>')
  })
  assert.match(JSON.stringify(await tools.list_mistakes.run(s,{course,keyword:'求解'})),/"items":\[\]/)
  await assert.rejects(tools.list_mistakes.run(fixture(async()=>ok('error')),{course}),/未获得/)
})
test('学期节次仅返回时间与周次，不发送身份字段', async()=>{
  const s=fixture(async()=>ok(JSON.stringify({result:1,data:{curriculum:{
    userName:'secret',currentWeek:5,lessonTimeConfigArray:['08:00-08:45','secret']}}})))
  const value=JSON.stringify(await tools.get_semester.run(s,{}))
  assert.match(value,/08:00-08:45/)
  assert.doesNotMatch(value,/secret/)
})
