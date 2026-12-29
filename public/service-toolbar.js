let sdk;
function within(promise, ms) {
  let handle;
  return Promise.race([promise,new Promise((_,reject) => {
    handle = setTimeout(() => reject(new Error('企微识别超时，请重新进入单聊工具栏')),ms);
  })]).finally(() => clearTimeout(handle));
}
export async function currentContact(api) {
  if (!/wxwork/i.test(navigator.userAgent)) throw new Error('当前页面未在企业微信内打开，请手动选择客户。');
  if (location.pathname !== '/' || location.search !== '?toolbar=1') throw new Error('请从已配置的单聊工具栏重新进入。');
  const config = await api('/service/toolbar/config');
  let current;
  try {
    if (!sdk) {
      const ww = await import('/wecom-sdk.js');
      const signature = (kind,url) => api('/service/toolbar/sign',{ kind,url:url.split('#')[0] });
      ww.register({ ...config,jsApiList:['getContext','getCurExternalContact'],
        getConfigSignature:url => signature('corp',url), getAgentConfigSignature:url => signature('agent',url) });
      sdk = ww;
    }
    const context = await within(sdk.getContext(), 15000);
    if (context.entry !== 'single_chat_tools') throw new Error('entry');
    current = await within(sdk.getCurExternalContact(), 12000);
    if (!current?.userId) throw new Error('contact');
  } catch (error) {
    sdk = undefined;
    const message = String(error?.errMsg || error?.err_msg || error?.message || '');
    if (message === 'entry' || /without context of external contact/i.test(message)) {
      throw new Error('仅支持外部客户单聊工具栏。群聊和普通工作台请手动选择客户。');
    }
    if (/no permission|permission denied|access denied/i.test(message)) {
      throw new Error('企微未授权识别当前客户。请核对客户联系的可调用应用、成员使用范围和应用签名。');
    }
    throw new Error('未能识别当前客户，请检查应用权限和签名，或重新打开单聊工具栏。');
  }
  const result = await api('/service/toolbar/resolve',{ entry:'single_chat_tools',userId:current.userId });
  // 只在当前页面内存比较上下文，不写入地址、存储或页面。
  return { ...result,proofKey:current.userId };
}
