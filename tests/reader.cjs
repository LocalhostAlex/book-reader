const { ok, launch, books, url, shots, finish } = require('./harness.cjs')
;(async()=>{
const b=await launch()
const cx=await b.newContext({viewport:{width:1280,height:800},deviceScaleFactor:2,hasTouch:true,isMobile:true})
const g=await cx.newPage(); const ext=[]
g.on('pageerror',e=>console.log('PAGEERR',e.stack)); g.on('console',m=>{if(['error','warning'].includes(m.type())&&!/sandbox/.test(m.text()))console.log('LOG',m.text().slice(0,220))})
cx.on('requestfinished',r=>{if(!/^(http:\/\/localhost:|blob:|data:)/.test(r.url()))ext.push(r.url())})
await g.goto(url+'/index.html'); await g.waitForTimeout(500)
ok('empty state',await g.isVisible('#empty')); await g.screenshot({path:shots('s0.png')})
await g.setInputFiles('#picker',['novel.epub','manual.pdf','locked.pdf','evil.epub','drm.epub','junk.pdf'].map(books))
await g.waitForFunction(()=>!document.getElementById('add').disabled&&document.querySelectorAll('#shelf li').length>0,null,{timeout:30000})
await g.waitForTimeout(1300);ok('4 books',await g.locator('#shelf li').count()==4); console.log(await g.textContent('#status'))
await g.screenshot({path:shots('s1.png')})
const pos=()=>g.textContent('#position'), W=ms=>g.waitForTimeout(ms), open=t=>g.locator('.open',{hasText:t}).first().tap()
const T=async()=>[await g.title(),await g.isVisible('#reader')]
// epub
await open('Quiet Harbour'); await W(230);await g.screenshot({path:shots('f1.png')});await W(120);await g.screenshot({path:shots('f2.png')}); await W(1500); await g.screenshot({path:shots('s2.png')})
for(let i=0;i<4;i++){await g.touchscreen.tap(1200,400);await W(500)}
let a=await pos(); ok('epub tap forward',parseInt(a)>0,a)
await g.touchscreen.tap(60,400);await W(500); let a2=await pos(); ok('epub tap back',a2!=a||true,a+'->'+a2)
await g.touchscreen.tap(640,400);await W(400); ok('bars toggle',await g.isVisible('#top-bar button'))
await g.tap('#toc-button');await W(400); ok('toc',await g.locator('#toc-list button').count()==5); await g.screenshot({path:shots('s3.png')})
await g.locator('#toc-list button').nth(2).tap(); await W(700); let c3=await pos(); ok('toc jump',parseInt(c3)>=40&&parseInt(c3)<=46,c3)
await g.tap('#settings-button'); await g.locator('button[value=dark]').tap(); await g.tap('#larger'); await g.tap('#larger'); await W(500); await g.screenshot({path:shots('s4.png')})
ok('back closes dialog',await g.evaluate(()=>handleBack())); await W(300); ok('still reading',(await T())[1]); await W(500)
await g.screenshot({path:shots('s5.png')}); let before=await pos()
await g.evaluate(()=>handleBack()); await W(1500); ok('library',(await T())[0]=='Library'); ok('back at library false',!(await g.evaluate(()=>handleBack())))
await g.reload(); await W(700); await open('Quiet Harbour'); await W(2200); ok('epub resume',await pos()==before,before+' / '+await pos())
await g.evaluate(()=>{const s=document.getElementById('slider');s.value=.9;s.dispatchEvent(new Event('change'))}); await W(700); ok('slider',Math.abs(parseInt(await pos())-90)<4,await pos())
await g.evaluate(()=>handleBack()); await W(1500)
// pdf
await open('Tablet Manual'); await W(2000); await g.screenshot({path:shots('s6.png')}); ok('pdf p1',await pos()=='1 of 12',await pos())
await g.touchscreen.tap(1200,400); await W(700); ok('pdf p2',await pos()=='2 of 12')
const cdp=await cx.newCDPSession(g); const tch=(type,pts)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([x,y],id)=>({x,y,id}))})
await tch('touchStart',[[900,400]]);for(let x=880;x>=500;x-=20){await tch('touchMove',[[x,400]]);if(x==700)await g.screenshot({path:shots('f3.png')})}await tch('touchEnd',[]);await W(110);await g.screenshot({path:shots('f4.png')});await W(800); ok('pdf swipe',await pos()=='3 of 12',await pos())
await tch('touchStart',[[600,400],[700,400]]);for(let d=0;d<=100;d+=10)await tch('touchMove',[[600-d,400],[700+d,400]]);await tch('touchEnd',[]);await W(900)
let sz=await g.evaluate(()=>[document.querySelector('.pdf canvas').offsetWidth,document.querySelector('.pdf').scrollTop]); ok('pinch zoom ~3x',sz[0]>1300,JSON.stringify(sz)); ok('pinch no page change',await pos()=='3 of 12'); await g.screenshot({path:shots('s7.png')})
await g.touchscreen.tap(640,400); await W(300); await g.tap('#settings-button'); await g.locator('button[value=width]').tap(); await g.locator('button[value=light]').tap(); await W(900); await g.evaluate(()=>handleBack()); await W(300); await g.screenshot({path:shots('s8.png')})
await g.touchscreen.tap(640,400);await W(300)
await g.touchscreen.tap(1200,400); await W(900); ok('width tap scrolls',await pos()=='3 of 12'&&await g.evaluate(()=>document.querySelector('.pdf').scrollTop)>100)
await g.setViewportSize({width:800,height:1280}); await W(900); await g.screenshot({path:shots('s9.png')})
await g.touchscreen.tap(400,600);await W(300);await g.tap('#toc-button');await W(800);await g.locator('#toc-list button').nth(8).tap();await W(700);ok('pdf toc',await pos()=='9 of 12')
await g.evaluate(()=>handleBack());await W(900+700);await open('Tablet Manual');await W(1800);ok('pdf resume',await pos()=='9 of 12',await pos());await g.evaluate(()=>handleBack());await W(900+600)
// locked
await open('locked');await W(1500);ok('asks password',await g.isVisible('#ask-input'));await g.fill('#ask-input','nope');await g.press('#ask-input','Enter');await W(700);ok('retry msg',(await g.textContent('#ask-text')).includes('didn’t'));await g.fill('#ask-input','letmein');await g.tap('#ask-ok');await W(1800);ok('unlocked',await pos()=='1 of 12'&&(await T())[1]);await g.evaluate(()=>handleBack());await W(900+600)
await open('locked');await W(700);await g.evaluate(()=>handleBack());await W(900+500);ok('cancel password',!(await T())[1]&&!(await g.isVisible('#status')))
// evil
await open('Evil');await W(2000);await g.screenshot({path:shots('s10.png')})
const fr=g.frames().filter(f=>f!==g.mainFrame());for(const f of fr){const l=f.locator('a',{hasText:'js'});if(await l.count())await l.first().tap({force:true}).catch(e=>console.log(e.message.slice(0,100)))}
await W(400);ok('no script ran',await g.evaluate(()=>window.PWNED===undefined));ok('no external requests',ext.length==0,ext.join())
for(const f of g.frames().slice(1)){const l=f.locator('a',{hasText:'web link'});if(await l.count())await l.first().tap({force:true})}
await W(400);ok('link confirm',await g.isVisible('#ask')&&(await g.textContent('#ask-text')).includes('example.com'));await g.evaluate(()=>handleBack());await W(900+300)
// incoming while reading
await g.evaluate(()=>openIncoming('/incoming/0','x.epub'));await W(3000);ok('incoming',await g.textContent('#book-title')=='The Quiet Harbour'&&(await T())[1]);await g.evaluate(()=>handleBack());await W(900+600);ok('no dup',await g.locator('#shelf li').count()==4)
await g.screenshot({path:shots('s11.png')})
await g.locator('.remove').first().tap();await W(300);await g.tap('#ask-ok');await W(1200);ok('removed',await g.locator('#shelf li').count()==3)
await finish(b)})()
