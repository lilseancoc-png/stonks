const { webkit, devices } = await import(process.env.PLAYWRIGHT_MODULE);
const {gzipSync} = await import("node:zlib");
const browser=await webkit.launch();
try {
 const board=/*board*/;
 const context=await browser.newContext({...devices['iPhone 13'], deviceScaleFactor:1, colorScheme:'dark'});
 /*cookie*/
 const page=await context.newPage();
 page.setDefaultTimeout(12000);
 await page.clock.install({time:now});
 await page.route('**/*', route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
 page.on('pageerror',e=>console.log('Error!',e.message));
 /*routes*/
 await page.goto(base+'/?tab=sports-nba'+(board?'':'&player=1966'));
 await page.locator(board?'.sp-prop':'.nb-quote').first().waitFor();
 const dump=async (name,bytes)=>{console.log('Fixture '+name);const b=bytes.toString('base64');for(let i=0;i<b.length;i+=2048)console.log('FData:'+b.slice(i,i+2048));console.log('End Fixture')};
 const name=board?'board':'player';
 const html=await page.evaluate(()=>{const el=document.documentElement.cloneNode(true);el.querySelectorAll('script,dialog,template,.page-pane:not(#page-pane-sports-nba),link').forEach(e=>e.remove());return '<!DOCTYPE html>'+el.outerHTML});

 await dump(name,await page.screenshot({type:'jpeg',quality:74,clip:{x:0,y:0,width:390,height:Math.min(1920,await page.evaluate(()=>document.body.scrollHeight))},fullPage:true}));
 for(const w of [320,375,390,430]) {
   await page.setViewportSize({width:w,height:844});
   const dims=await page.evaluate(()=>[innerWidth,document.body.scrollWidth,document.documentElement.scrollWidth,document.querySelector('.nb-plot,.nb-cards')?.getBoundingClientRect().top]);
   console.log('Dimensions',name,w,dims)
 }
 console.log('Width',await page.evaluate(()=>[innerWidth,document.body.scrollWidth,document.documentElement.scrollWidth]));
} finally {await browser.close();server.close();}
