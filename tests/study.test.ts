import test from 'node:test'
import assert from 'node:assert/strict'
import { CookieJar } from 'tough-cookie'
import { School, endpoints, type Transport } from '../src/http.ts'
import { deadlines, tools } from '../src/study.ts'
import { beijing, dateOf, detail, pending, works, exams } from '../src/parse.ts'

const now=Date.parse('2026-12-31T12:00+08:00')
const site='https://mooc1.chaoxing.com/mooc-ans/mooc2/work/'
const catalog=(n=1)=>Array.from({length:n},(_,i)=>
  '<div class="course"><a href="/visit/stucoursemiddle?courseid=111&clazzid='+i+'&cpi=999"></a>'+
  '<span class="course-name" title="测试课"></span><p class="line2 color3" title="老师"></p></div>').join('')
const item=(status:string, name:string)=>'<li data="'+encodeURIComponent(site+'task?enc=private')+
  '" onclick="goTask(this);"><p class="overHidden2 fl">'+name+'</p><p class="status fl">'+status+'</p></li>'
const ok=(body:string)=>({status:200,body})
const redirect=(location:string)=>({status:302,body:'',location})
function fixture(extra:Transport,n=1){
  return new School(new CookieJar(), async (url,headers,body)=>{
    const key=url.origin+url.pathname
    if(key===endpoints.base) return ok("var fid = '123';")
    if(key===endpoints.courses) return ok(catalog(n))
    if(key===endpoints.middle) return redirect('https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu')
    if(url.pathname.endsWith('/stu')) return ok('<input id="workEnc" value="secret">')
    return extra(url,headers,body)
  })
}
test('北京时间、当天精确到分、跨年、无效日期与明确年份',()=>{
  assert.equal(dateOf('12-31 12:00',now),now)
  assert.equal(dateOf('02-30 12:00',now),null)
  assert.equal(dateOf('12-31 24:15',now),null)
  assert.equal(beijing(dateOf('01-01 00:00',now)!),'2027-01-01 00:00')
  assert.equal(beijing(dateOf('2024-01-01 00:00',now)!),'2024-01-01 00:00')
  assert.equal(detail('作答时间: 12-10 09:00 至 12-31 12:00',now).overdue,true)
  assert.equal(detail('作答时间: 12-10 09:00 至 12-31 12:01',now).overdue,false)
  assert.equal(detail('题量：4',now).overdue,null)
})
test('空页面、未完整识别和确实无作业分别处理',()=>{
  assert.throws(()=>works('<html>unknown</html>'))
  assert.throws(()=>works('<span>0/2</span>'+item('未交','作业')))
  assert.deepEqual(works('<p>暂无作业</p>'),[])
  assert.ok(pending('已截止（未交）') && pending('打回重做') && !pending('待批阅'))
})
test('作业看板跳过已交作业，处理预览、排序、日期范围与签名隔离',async()=>{
  let count=0
  const s=fixture(async u=>{
    if(u.pathname.endsWith('/list'))return ok(item('已提交','忽略')+item('待提交','过期')+
      item('未交','近期')+item('未交','远期'))
    if(u.pathname.endsWith('/task'))return redirect(site+'preview')
    return ok('题量: 3 作答时间: 12-01 10:00 至 '+['12-31 11:00','01-01 08:00','02-01 10:00'][count++])
  })
  const data=await deadlines(s,'',7,now)
  assert.equal(count,3)
  assert.equal(data.complete,true)
  assert.deepEqual(data.assignments.map(r=>r.title),['近期','过期'])
  assert.doesNotMatch(JSON.stringify(data),/enc=|private|secret|cpi|999/)
})
test('需要进入作答页则保留未知时间，不跟随跳转',async()=>{
  const seen:string[]=[]
  const s=fixture(async u=>{
    seen.push(u.pathname)
    return u.pathname.endsWith('/list') ? ok(item('未交','报告')) : redirect(site+'dowork')
  })
  const data=await deadlines(s,'',7,now)
  assert.equal(data.complete,false)
  assert.equal(data.unknown,1)
  assert.equal(data.assignments[0].deadline,null)
  assert.match(data.assignments[0].reason!,/作答页/)
  assert.equal(seen.length,2)
})
test('课程查询失败时绝不误报没有作业',async()=>{
  const data=await deadlines(fixture(async()=>{throw new Error('sensitive')}),'',7,now)
  assert.equal(data.checked,0)
  assert.equal(data.failed.length,1)
  assert.equal(data.complete,false)
  assert.doesNotMatch(JSON.stringify(data),/sensitive/)
})
test('出现人工验证后停止，未继续访问后续课程、也未请求验证页',async()=>{
  let requests=0
  const s=fixture(async()=>{requests++;return redirect('https://mooc1.chaoxing.com/antispiderShowVerify.ac')},3)
  const data=await deadlines(s,'',7,now)
  assert.equal(requests,1)
  assert.equal(data.complete,false)
  assert.equal(data.unchecked.length,3)
  assert.equal(data.checked,0)
  assert.match(data.stopped!,/人工验证/)
})
test('同名班级不默认选第一个，单份作业只读已提交详情',async()=>{
  const s=fixture(async u=>{
    if(u.pathname.endsWith('/list'))return ok(item('已完成','报告'))
    if(u.pathname.endsWith('/task'))return redirect(site+'view')
    return ok('作业详情 题量: 3 满分: 100 个人得分: 66')
  },2)
  await assert.rejects(tools.list_homework.run(s,{course:'测试课'}),/多门/)
  const result=await tools.get_homework_detail.run(s,{course:'测试课〔2〕',index:1})
  assert.match(JSON.stringify(result),/"questions":3/)
  assert.doesNotMatch(JSON.stringify(result),/66|个人得分|enc=/)
})
test('课表合并教学周，保留具体日期，对缺失课表报告未知',async()=>{
  const s=fixture(async(_url,_headers,body)=>{
    const w=Number(new URLSearchParams(body).get('week')||1)
    return ok(JSON.stringify({result:1,data:{curriculum:{maxWeek:3,currentWeek:1,
      userName:'private',firstWeekDate:Date.parse('2026-09-07T00:00+08:00')},
      lessonArray:w===3 ? null : [{name:'测试课',dayOfWeek:2,weeks:String(w),beginNumber:1}]}}))
  })
  const result=JSON.stringify(await tools.get_schedule.run(s,{}))
  assert.match(result,/"weeks":\[1,2\]/)
  assert.match(result,/"unverifiedWeeks":\[3\]/)
  assert.doesNotMatch(result,/private/)
  assert.match(JSON.stringify(await tools.get_schedule.run(s,{week:2})),/2026-09-15/)
})
test('考试只返回安排、不返回分数，陌生页面不能当成空列表',()=>{
  const ex=exams('<tr class="dataTr">'+['x','模拟考试','日期','120','未开始','未交','private','线上']
    .map(t=>'<td>'+t+'</td>').join('')+'</tr>')
  assert.equal(ex[0].name,'模拟考试')
  assert.doesNotMatch(JSON.stringify(ex),/private/)
  assert.throws(()=>exams('未知页面'))
})
test('只读通知列表，按未读和关键词过滤，屏蔽脚本和签名链接',async()=>{
  const s=fixture(async u=>{
    assert.equal(u.href,endpoints.notices)
    return ok(JSON.stringify({status:true,notices:{lastPage:true,list:[
      {title:'已读',content:'作业',isread:1},
      {title:'更新',content:'作业 <script>secret</script> https://example.org/?enc=secret',isread:'0'},
      {title:'其他',content:'无关',isread:0}
    ]}}))
  })
  const result=JSON.stringify(await tools.list_notices.run(s,{keyword:'作业',unread_only:true}))
  assert.match(result,/更新/)
  assert.doesNotMatch(result,/其他|已读|secret|example.org/)
})
