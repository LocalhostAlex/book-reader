const { ok, launch, books, url, shots, finish } = require('./harness.cjs')
;(async()=>{const b=await launch()
const cx=await b.newContext({viewport:{width:1280,height:800},hasTouch:true,isMobile:true});const g=await cx.newPage()
g.on('pageerror',e=>console.log('ERR',e.stack));let nav=[];await cx.route('https://github.com/**',r=>{nav.push(r.request().url());r.abort()})
for(const id of['download','whats-new']){await g.goto(url+'/index.html?v=1.0.4');await g.waitForTimeout(500);await g.tap('#update-button');await g.waitForTimeout(500);if(id=='download')await g.screenshot({path:shots('up.png')});
if(id=='download'){ok('back closes',await g.evaluate(()=>handleBack()));await g.waitForTimeout(400);ok('hidden',!(await g.isVisible('#update')));await g.tap('#update-button');await g.waitForTimeout(400)}
await g.tap('#'+id);await g.waitForTimeout(500)}
ok('links',nav.join()==['/latest/download/BookReader.apk','/latest'].map(x=>'https://github.com/LocalhostAlex/book-reader/releases'+x).join(),nav.join());await finish(b)})()
