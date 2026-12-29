import {expect, test} from '@playwright/test';

test('phone switches terminals and clears the previous conversation and draft', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  const terminals = ['MacBook-Pro.local', '办公室电脑'].map((device, index) => ({
    device, terminalId: String(index), online: true, ready: true, composer: true, expiresAt: '2030-01-01',
    projects: [{id: 'same', name: 'homepodflow'}],
  }));
  const now = Math.floor(Date.now()/1000);
  const titles = ['优化远程控制页面与 Codex 配置同步','查看电脑设置的延迟','查找支持声卡延迟同步的播放器',
    '拉取最新代码并检查 Bug','检查设备的连接状态','生成更新分享海报','优化影图模式切换体验','添加快捷指令'];
  const sent: object[] = [];
  await page.route('**/api/v1/remote/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/status')) return route.fulfill({json: {state: 'EXPIRED'}});
    if (url.pathname.endsWith('/workspace')) return route.fulfill({json: {...terminals[0], terminals}});
    const target = url.searchParams.get('terminalId');
    const body = route.request().postDataJSON();
    if (body.kind === 'send') sent.push({target,...body});
    const data = body.kind === 'threads' ? titles.map((title,i) => ({
      id: 'thread' + i, title: target === '0' ? title : '办公室 ' + title, updatedAt:now - i*86400*4,
    })) : body.kind === 'models' ? [{model:'astra',name:'6.3 Astra',efforts:['low','medium','high','xhigh'],defaultEffort:'medium'}]
      : body.kind === 'send' ? {id:body.threadId} : {running:false, updatedAt:now, messages:[
        {role:'assistant',id:'a',text:'目前确认的是保存的校准参数，尚未确认本次播放实际生效的延迟。我没有修改任何设置。'},
        {role:'user',id:'b',text:'给驱动填的值是多少'},
        {role:'assistant',id:'c',text:'当前驱动实际填入的延迟是 **2398 ms (2.398 秒)**。\n\n刚刚读取了声卡 API 的参数。\n\n- 采样率：48,000 Hz\n- Stream Latency：115,104 帧\n- Device Latency：0 帧\n- Safety Offset：0 帧\n\n换算：115104 ÷ 48000 = **2.398 秒**。\n\n比校准目标 2405 ms 少了 **7 ms**。'}]};
    return route.fulfill({json: {data}});
  });
  await page.goto('/remote');
  await page.addStyleTag({content: 'nextjs-portal {display:none !important}'});
  const shot = async (name: string) => {
    if (process.env.REMOTE_SHOTS) await page.screenshot({path: process.env.REMOTE_SHOTS + '/' + name + '.png'});
  };
  await expect(page.getByText(titles[1], {exact:true})).toBeVisible();
  await shot('list');
  await page.getByText(titles[1], {exact:true}).click();
  await expect(page.getByText('2.398 秒', {exact:true})).toBeVisible();
  const input = page.getByLabel('消息', {exact:true});
  await input.focus();
  await shot('chat');
  await page.getByLabel('添加',{exact:true}).click();
  await expect(page.getByText('照片')).toBeVisible();
  await shot('attach');
  const screenshot = await page.screenshot();
  const [photo] = await Promise.all([page.waitForEvent('filechooser'),page.getByText('照片').click()]);
  await photo.setFiles({name:'sample.png',mimeType:'image/png',buffer:screenshot});
  await expect(page.getByAltText('待发送图片')).toBeVisible();
  await page.getByLabel('添加',{exact:true}).click();
  await page.getByText('模型与推理强度').click();
  await page.getByText('6.3 Astra').click();
  await page.getByLabel('关闭菜单').click();
  await page.getByLabel('移除图片').click();
  await page.getByRole('button',{name:/6.3 Astra/}).click();
  await shot('effort');
  await page.getByText('超高',{exact:true}).click();
  await page.getByText('完成',{exact:true}).click();
  await page.getByLabel('添加',{exact:true}).click();
  const [secondPhoto] = await Promise.all([page.waitForEvent('filechooser'),page.getByText('照片').click()]);
  await secondPhoto.setFiles({name:'sample.png',mimeType:'image/png',buffer:screenshot});
  await expect(page.getByAltText('待发送图片')).toBeVisible();
  await input.fill('下一步');
  await page.getByLabel('发送消息').click();
  await expect.poll(() => sent.length).toEqual(1);
  expect(sent[0]).toMatchObject({target:'0',projectId:'same',threadId:'thread1',text:'下一步',model:'astra',effort:'xhigh',image:expect.stringMatching(/^data:image\/jpeg;base64,/)});
  await input.fill('未发送');
  await page.getByLabel('更多').click();
  await page.getByText('置顶会话').click();
  await page.getByLabel('返回会话列表').click();
  await expect(page.getByText('置顶',{exact:true})).toBeVisible();
  await page.getByText('办公室电脑',{exact:true}).click();
  await expect(page.getByText('给驱动填的值是多少')).toHaveCount(0);
  await page.getByText('办公室 ' + titles[1]).click();
  await expect(input).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByLabel('返回会话列表').click();
  await page.getByText('全部',{exact:true}).click();
  await page.getByRole('button',{name:'向 Codex 提问'}).click();
  await expect(page.getByText('选择新会话的项目')).toBeVisible();
});

test('legacy desktop, narrow dark screen, project filter and text attachment',async ({page}) => {
  await page.setViewportSize({width:320,height:568});
  await page.addInitScript(() => localStorage.setItem('cb-theme','dark'));
  const terminal = {terminalId:'legacy',device:'Windows', online:true,ready:true,
    projects:[{id:'x',name:'测试项目'},{id:'y',name:'另一个项目'}]};
  await page.route('**/api/v1/remote/**', route => {
    if (route.request().url().endsWith('/workspace')) return route.fulfill({json:{...terminal,terminals:[terminal]}});
    if (route.request().url().endsWith('/status')) return route.fulfill({json:{state:'EXPIRED'}});
    return route.fulfill({json:{data:[]}});
  });
  await page.goto('/remote');
  await page.addStyleTag({content:'nextjs-portal {display:none !important}'});
  await page.getByLabel('按项目筛选').click();
  await page.getByText('测试项目').click();
  await page.getByRole('button',{name:'向 Codex 提问'}).click();
  await page.getByLabel('添加',{exact:true}).click();
  await expect(page.getByText('照片')).toHaveCount(0);
  await expect(page.getByText('模型与推理强度')).toHaveCount(0);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),page.getByText('插入文本文件').click()]);
  await chooser.setFiles({name:'note.md',mimeType:'text/markdown',buffer:Buffer.from('文件内容')});
  await expect(page.getByLabel('消息',{exact:true})).toHaveValue('note.md\n文件内容');
  await page.setViewportSize({width:320,height:350});
  await expect(page.getByLabel('发送消息')).toBeInViewport();
  if (process.env.REMOTE_SHOTS) await page.screenshot({path:process.env.REMOTE_SHOTS + '/dark.png'});
});

test('mobile transfers the original document and downloads a project file', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  const terminal = {terminalId:'desktop',device:'Windows', files:true, composer:true, online:true, ready:true,
    projects:[{id:'p',name:'示例项目'}]};
  const file = Buffer.alloc(524300, 65);
  const path = 'Bridge Files/upload-abc123/测试.pdf';
  const chunks:Buffer[] = [];
  let sent = false;
  await page.route('**/api/v1/remote/**', async route => {
    const req = route.request();
    if (req.url().endsWith('/workspace')) return route.fulfill({json:{...terminal,terminals:[terminal]}});
    if (req.url().endsWith('/status')) return route.fulfill({json:{state:'EXPIRED'}});
    const body = req.postDataJSON();
    let data:unknown;
    switch (body.kind) {
      case 'threads': data=[{id:'t',title:'示例会话'}]; break;
      case 'models': data=[]; break;
      case 'read': data={running:false,messages:sent ? [{role:'user',text:'请总结',files:[path],id:'u'}] : []}; break;
      case 'upload': {
        const bytes = Buffer.from(body.data,'base64');
        chunks.push(bytes);
        const offset = body.offset + bytes.length;
        data = {offset,path:offset === file.length ? path : undefined};
        break;
      }
      case 'send':
        expect(body).toMatchObject({threadId:'t',projectId:'p',attachment:path,text:'请总结'});
        sent=true;
        data={id:'t'};
        break;
      case 'files': data=[{name:'报告.pdf',directory:false}]; break;
      case 'download': data={stamp:1,size:file.length,data:file.subarray(body.offset,body.offset+524288).toString('base64')}; break;
    }
    return route.fulfill({json:{data}});
  });
  await page.goto('/remote');
  await page.getByText('示例会话').click();
  await page.getByLabel('添加',{exact:true}).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),page.getByText('文件、音频或视频').click()]);
  await chooser.setFiles({name:'测试.pdf',mimeType:'application/pdf',buffer:file});
  await page.getByLabel('消息',{exact:true}).fill('请总结');
  await page.getByLabel('发送消息').click();
  await expect(page.getByRole('button',{name:'测试.pdf'})).toBeVisible();
  expect(Buffer.concat(chunks).equals(file)).toBe(true);
  await page.getByLabel('项目文件').click();
  const [download] = await Promise.all([page.waitForEvent('download'),page.getByText('报告.pdf').click()]);
  expect(download.suggestedFilename()).toBe('报告.pdf');
  const {readFile} = await import('node:fs/promises');
  expect((await readFile(await download.path())).equals(file)).toBe(true);
});
