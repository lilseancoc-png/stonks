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
 if(board){
   await page.route('**/api/auth/me?sports=board&sport=nba*',async route=>{
     const response=await route.fetch(), json=await response.json();
     const first=json.games[0]; for(let i=2;i<=6;i++)json.games.push({...first,game_id:'g'+i,home_team:'H'+i,away_team:'A'+i});
     await route.fulfill({response,json});
   });
   await page.route('**/api/auth/me?sports=props&sport=nba*',async route=>{
     const response=await route.fetch(), json=await response.json();
     const slate=json.slates.find(x=>x.day==='today'), a=slate.offers[0];
     console.log('Fixture shape',a.offer_type,a.risk,a.low,a.team,a.game_id,json.sources.lines.state);
     for(let i=2;i<=6;i++)slate.offers.push({...a,team:'H'+i,opponent:'A'+i,player_id:'id'+i,player_name:'Player '+i,game_id:'g'+i,offer_id:'offer'+i,low:.6});
     for(let i=1;i<=3;i++)slate.offers.push({...a,player_id:'add'+i,player_name:'Extra '+i,offer_id:'extra'+i,low:.55});
     await route.fulfill({response,json});
   })
 }
 await page.goto(base+'/?tab=sports-nba'+(board?'':'&player=1966'));
 await page.locator(board?'.sp-prop':'.nb-quote').first().waitFor();
 const dump=async (name,bytes)=>{console.log('Fixture '+name);const b=bytes.toString('base64');for(let i=0;i<b.length;i+=2048)console.log('FData:'+b.slice(i,i+2048));console.log('End Fixture')};
 const name=board?'board':'player';
 const html=await page.evaluate(()=>{const el=document.documentElement.cloneNode(true);el.querySelectorAll('script,dialog,template,.page-pane:not(#page-pane-sports-nba),link').forEach(e=>e.remove());return '<!DOCTYPE html>'+el.outerHTML});

 await dump(name,await page.screenshot({type:'jpeg',quality:74,clip:{x:0,y:0,width:390,height:Math.min(1920,await page.evaluate(()=>document.body.scrollHeight))},fullPage:true}));
 for(const w of [320,375,390,430]) {
   await page.setViewportSize({width:w,height:844});
   const dims=await page.evaluate(()=>[innerWidth,document.body.scrollWidth,document.documentElement.scrollWidth,document.querySelector('.nb-plot,.nb-cards')?.getBoundingClientRect().top]);
   console.log('Dimensions',name,w,dims);
   assert(dims[1]<=w+1 && dims[2]<=w+1);
   if(!board){
     const widths=await page.locator('.nb-more .sp-fc,.nb-more .sp-log,.nb-more .sp-lines,.nb-ranks,.nb-trends .nb-stats').evaluateAll(els=>els.map(el=>[el.className,el.clientWidth,el.scrollWidth]));
     console.log('Dimensions internal',w,JSON.stringify(widths));
   }
 }
 await page.setViewportSize({width:390,height:844});
 if(board){
   await page.locator('.sp-nav-edit summary').tap();
   await page.locator('[data-nb-view=games]').tap();
   console.log('Extras count',await page.locator('[data-nb-extra]').count(), 'Flex count',await page.locator('[data-nb-size]').count());
   await page.locator('.nb-flex [data-nb-size="4"]').tap();
   await page.locator('.nb-flex summary').tap();
   const set=async (k,v)=>page.locator('[data-nb-tier="'+k+'"]').fill(String(v));
   await set(4,1.5); await set(3,.5);
   await page.locator('[data-nb-check]').tap();
   assert.match(await page.locator('.nb-flex [role=status]').innerText(),/Pass at this payout/);
   await set(4,10);await set(3,1.5);
   await page.locator('[data-nb-check]').tap();
   await page.locator('[data-nb-transfer]').tap();
   const draft=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('stonks-sports-draft-v1')));
   assert.equal(draft.legs.length,4);assert.equal(draft.format,'flex');assert.equal(draft.payouts[4],10); assert.equal(new Set(draft.legs.map(x=>x.game_id)).size,4);assert.equal(draft.legs[0].threshold,15.5);
   console.log("Flex passed",draft.legs.length);
 }else{
   await page.locator('.nb-phone-find').tap();
   await page.locator('[data-nb-query]').fill('curry');
   await page.locator('.nb-search [data-sp-player]').first().waitFor();
   await page.locator('.nb-search [data-nb-find]').tap();
   await page.locator('.nb-game').nth(1).tap();
   assert.equal(await page.locator('.nb-game').nth(1).getAttribute('aria-pressed'),'true');
   await page.locator('[data-nb-line]').fill('17.5');
   await page.locator('[data-nb="reset"]').tap();
   await page.locator('[data-nb="stat"][data-val=assists]').tap();
   await page.locator('[data-nb-tabs]').selectOption('log');
   await page.locator('.sp-ptab-body .sp-log').first().waitFor();
   await page.locator('#nb-menu').tap();await page.locator('#settings').waitFor();
   await page.locator('#theme').tap();
   await page.locator('#nb-menu').tap();
   await page.locator('[data-nb-tabs]').selectOption('overview');
   await page.locator('.nb-plot').first().waitFor();
   await dump('light',await page.screenshot({type:'jpeg',quality:78,clip:{x:0,y:0,width:390,height:Math.min(3600,await page.evaluate(()=>document.body.scrollHeight))},fullPage:true}));
   console.log("Touches passed");
 }
 console.log('Width',await page.evaluate(()=>[innerWidth,document.body.scrollWidth,document.documentElement.scrollWidth]));
} finally {await browser.close();server.close();}
