let sdk;
function within(promise, ms) {
  let handle;
  return Promise.race([promise,new Promise((_,reject) => {
    handle = setTimeout(() => reject(new Error('企微识别超时，请重新进入单聊工具栏')),ms);
  })]).finally(() => clearTimeout(handle));
}
export async function chatPeer(api) {
  if (!/wxwork/i.test(navigator.userAgent)) throw new Error('当前页面未在企业微信内打开，请手动选择客户。');
  if (location.pathname !== '/' || location.search !== '?toolbar=1') throw new Error('请从已配置的单聊工具栏重新进入。');
  const config = !sdk && await api('/service/toolbar/config');
  let current;
  try {
    if (!sdk) {
      const ww = await import('/wecom-sdk.js');
      const signature = (kind,url) => api('/service/toolbar/sign',{ kind,url:url.split('#')[0] });
      ww.register({ ...config,jsApiList:['getContext','getCurExternalContact','sendChatMessage'],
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
  return current.userId;
}
export async function currentContact(api) {
  // 每次工作台识别都沿用后台权限检查。
  if (sdk) await api('/service/toolbar/config');
  const current = { userId:await chatPeer(api) };
  const result = await api('/service/toolbar/resolve',{ entry:'single_chat_tools',userId:current.userId });
  // 只在当前页面内存比较上下文，不写入地址、存储或页面。
  return { ...result,proofKey:current.userId };
}

export async function sendConfirmedText(api, peer, content, stillActive) {
  if (!peer || !content?.trim() || await chatPeer(api) !== peer || !stillActive() || document.hidden) {
    throw new Error('当前会话已变化，未调用发送。请重新读取。');
  }
  try {
    // 不经后端转发，不写剪贴板，不重试。移动端成功后由企业微信返回原会话。
    const result = await within(sdk.sendChatMessage({ msgtype:'text', text:{content}, enterChat:true }), 20000);
    if (result?.errMsg !== 'sendChatMessage:ok' || Number(result.errCode) !== 0) throw new Error();
  } catch (error) {
    const msg = String(error?.errMsg || error?.err_msg || '');
    if (/cancel/i.test(msg)) throw new Error('已取消发送。请回到会话核对。');
    if (/permission|access denied|without context|function not exist/i.test(msg)) {
      throw new Error('当前企微客户端或应用权限不支持发送，请核对会话并检查版本及客户联系授权。');
    }
    throw new Error('未取得发送成功的回执。请先核对原会话，避免重复发送。');
  }
}
