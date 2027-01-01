const { ok, launch, books, url, shots, finish } = require('./harness.cjs')
;(async()=>{const b=await launch()
const cx=await b.newContext({viewport:{width:1280,height:800},hasTouch:true,isMobile:true});const g=await cx.newPage()
g.on('pageerror',e=>console.log('ERR',e.stack))
await g.goto(url+'/index.html');await g.setInputFiles('#picker',['novel.epub','manual.pdf'].map(books));await g.waitForFunction(()=>document.querySelectorAll('#shelf li').length==2);await g.waitForTimeout(1200)
const W=ms=>g.waitForTimeout(ms),pos=()=>g.textContent('#position')
await g.locator('.open',{hasText:'Quiet'}).tap();await W(2000)
const seq=[];for(let i=0;i<8;i++){seq.push(await pos());await g.touchscreen.tap(1200,400);await W(1100)}seq.push(await pos());ok('every tap turns a page',new Set(seq).size==9,seq.join(' '))
for(let i=0;i<8;i++){await g.touchscreen.tap(60,400);await W(1100)}ok('back to start',await pos()==seq[0])
for(const d of [60,120,200,330]){for(let i=0;i<4;i++){await g.touchscreen.tap(1200,400);await W(d)}await W(2500);const r=await pos();for(let i=0;i<4;i++){await g.touchscreen.tap(60,400);await W(d)}await W(2500);ok(`4 taps ${d} ms apart`,r==seq[4]&&await pos()==seq[0],r)}
const cdp=await cx.newCDPSession(g);const sw=async(a,b)=>{const T=(type,x)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y:400}]});await T('touchStart',a);for(let i=1;i<=12;i++){await T('touchMove',a+(b-a)*i/12);await W(12)}await T('touchEnd');await W(1200)}
await sw(900,300);const s1=await pos();await sw(900,300);const s2=await pos();await sw(300,900);ok('epub swipe',s1==seq[1]&&s2==seq[2]&&await pos()==seq[1])
await g.evaluate(()=>handleBack());await W(1500)
// swap theme, shelves
for(const t of['sepia','dark']){await g.evaluate(t=>document.documentElement.dataset.theme=t,t);await W(300);await g.screenshot({path:shots(`th-${t}`)})}
await g.locator('.open',{hasText:'Manual'}).tap();await W(2000)
for(let i=0;i<5;i++){await g.touchscreen.tap(1200,400);await W(90)}await W(1200);ok('5 fast pdf taps',await pos()=='6 of 12'&&await g.locator('.leaving').count()==0&&await g.locator('.pdf canvas').count()==1,await pos())
const [w]=await g.evaluate(()=>{const c=document.querySelector('.pdf canvas');return[c.width]});ok('canvas alive',w>0)
await g.screenshot({path:shots('after.png')})
await g.evaluate(()=>handleBack());await W(250);await g.screenshot({path:shots('close.png')});await W(1500)
// reduced motion
await g.emulateMedia({reducedMotion:'reduce'});await g.locator('.open',{hasText:'Quiet'}).tap();await W(700);await g.touchscreen.tap(1200,400);await W(500);ok('reduced motion',await g.isVisible('#reader'));await g.evaluate(()=>handleBack());await W(400);ok('closed',!(await g.isVisible('#reader')))
await finish(b)})()
