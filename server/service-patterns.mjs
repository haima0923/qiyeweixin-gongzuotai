// 私人经验只用封闭词表。问题决定主题，追问、措辞和顺序只从本人真正发出的文字提取。
import { classify, normalize } from './service-cargo.mjs';
import { fields } from './service-questions.mjs';

const intents = { quote:'运费询价', route:'运输方式', time:'运输时效', track:'物流查询', delivery:'目的地交付',
  consolidate:'合并出运', customs:'清关与税费', battery:'含电货物', special:'特殊货物', warehouse:'仓库收货',
  packing:'入仓与包装', documents:'申报资料', volume:'体积计算', damage:'货物破损', aftercare:'售后处理' };
const safe = new Set(['quote','time','track','route','delivery','consolidate']);
const languages = {zh:'中文',fr:'法语',en:'英语',ar:'阿拉伯语'};
const requests = {
  product:/品名|什么(?:产品|货|东西)|哪种货|什么样的货|货名|产品名称|货物名称|produit|marchandise|product|what goods|نوع (?:ال)?بضاعة/,
  size:/多少(?:个)?方|几(?:个)?方|方数|体积|立方|尺寸|长宽高|箱规|cbm|volume|dimensions|حجم|أبعاد/,
  weight:/毛重|多少(?:公)?斤|多重|重量|多少公斤|几公斤|几吨|公斤数|poids|weight|وزن/,
  count:/几箱|几件|多少箱|多少件|箱数|件数|多少个箱|nombre de (?:colis|cartons)|how many (?:packages|boxes|cartons)|carton count|عدد (?:ال)?(?:كراتين|صناديق|طرود)/,
  pickup:/提货城市|哪里(?:发|提)|哪(?:里|个城市)出|从哪|哪儿发|发货地|出发地|货在哪|起运|ville de départ|ville de collecte|origin|pickup city|where.{0,12}from|مدينة (?:ال)?(?:شحن|استلام)/,
  destination:/收货城市|目的(?:地|城市|港)|(?:发|到|送|去)哪|哪个城市收|ville de livraison|destination|which city|مدينة (?:ال)?(?:توصيل|تسليم)/,
  photo:/照片|实物图|图片|产品图|拍(?:个|一张)?照|发个图|photos?|pictures?|صور/,
  date:/什么时候发|什么时候好|何时发|发货时间|发货日期|备好|货好时间|出货时间|预计到仓|ready date|shipping date|date de départ|تاريخ الشحن/,
  tracking:/单号|运单号码|跟踪号|tracking|num[eé]ro de suivi|رقم التتبع/,
  packaging:/什么包装|包装方式|怎么包装|emballage|packaging|تغليف/,
  mode:/海运还是空运|走空运|走海运|海运或空运|sea or air|maritime ou aérien|بحري أم جوي/,
  purpose:/用途|用来做什么|utilisation|usage|used for|purpose|استخدام/,
  material:/材质|材料|matière|material|المادة/,
  suppliers:/几家|多少家|供应商数量|how many suppliers|combien de fournisseurs|عدد الموردين/,
};
const checkOnly={
  packingList:['装箱单',/装箱单|货物清单|packing list|liste de colisage|قائمة التعبئة/],
  invoice:['商业发票',/发票|invoice|facture|فاتور/],
  valueRange:['货值范围',/货值|申报价值|declared value|valeur déclarée|قيمة البضاعة/],
  brand:['品牌情况',/品牌|牌子|商标|brand|marque|علامة تجارية/],
  components:['成分说明',/成分|配方|composition|ingredients|مكونات/],
  batteryInfo:['电池资料',/容量|电池型号|电池类型|电池资料|battery type|capacité|سعة البطارية/],
};
const requestMark=/发我|发下|发一下|给我|提供|告诉|需要|要看|得看|确认一下|看下|看看|有没有|多少|什么|几箱|几方|方便|麻烦|[?؟]|(?:could|can) you|please|pouvez.vous|pourriez.vous|merci de|من فضلك|يرجى/;
const tone = {
  zh:{
    trouble:[/麻烦(?:你|您)?(?:把|发|给|提供|说|补|告)/,'麻烦发我','。'],
    convenient:[/方便.{0,6}(?:发|给|告|提|说|看)/,'方便发一下','吗？'],
    direct:[/发我|给我发|把.{1,15}发给我|发一下|给我看/,'发我一下','吧。'],
    please:[/请(?:你|您)?(?:把|发|给|提供|说|补|告)/,'请提供一下','。'],
    short:[/多少方|几方|什么货|多重|几箱|从哪|送到哪|在哪发/,'我先确认一下','。'],
  },
  en:{ please:[/\bplease\b/,'Please send me ','.'],could:[/\bcould you\b/,'Could you share ','?'],
    can:[/\bcan you\b/,'Can you send me ','?'] },
  fr:{ thanks:[/merci de/,'Merci de me préciser ','.'],can:[/pouvez.vous/,'Pouvez-vous me préciser ',' ?'],
    could:[/pourriez.vous/,'Pourriez-vous me préciser ',' ?'] },
  ar:{ please:[/من فضلك/,'من فضلك، أرسل لي ','.'],could:[/هل (?:يمكن|ممكن)/,'هل يمكنكم تزويدي بتفاصيل عن ','؟'],
    send:[/يرجى/,'يرجى إرسال ','.'] },
};
// 要核实的公司规则只生成编辑草稿。所有句子来自固定模板，不能把某票条件当成业务规则。
const gaps = [
  ['minimum',/起运量?|最低(?:消费|收|多少|方数)|起步价|最少(?:多少|几|要)|最低计费|最低起|几方起|minimum (?:volume|charge|shipment)|حد أدنى/,
    '最低起运量与收费','货量比较少，起运量和最低收费怎么算？','货物品名、总毛重和装箱后的体积','按运输方式、货物和目的地核实起运量及最低收费。','起运量，最低收费，起步价，最低计费'],
  ['pay',/怎么付|如何付|付[款费]方式|付款时间|支付方式|到付|月结|预付|货到付款|怎么结算|收款方式|paiement|how (?:can|do) i pay|pay on delivery|الدفع/,
    '付款方式与结算时间','运费什么时候付，支持到付吗？','出运方式和收货城市','结算方式、币种及账期逐票确认。不得提供历史收款账号。','付款方式，支付方式，到付，月结，付款时间'],
  ['insurance',/投保|买保险|有保险|保价|货运险|运输险|保险费|上保险|保险吗|insurance|assurance|تأمين/,
    '货物保险与保价','能否投保，保险怎么计算？','品名、包装方式和货值范围','保障范围、费率、除外责任和理赔条件以正式条款为准。','保险，投保，保价，保险费'],
  ['storage',/仓租|仓储费|存放.{0,4}(?:天|久)|免费仓储|免费.{0,3}(?:仓|存放)|堆存费|stockage|storage fee|تخزين/,
    '仓储期限与仓租','可以先放在仓库吗，仓储费怎么收？','要送的仓库、预计入仓时间和存放天数','按仓点和实际货量核实仓储条件，不承诺免费期限。','仓租，仓储费，存放多久，免费仓储'],
  ['hours',/营业时间|收货时间|几点.{0,4}(?:开|关|收|下班)|仓.{0,6}(?:周末|周日|星期天|放假)|(?:周末|星期天|周日|节假日).{0,6}(?:收|仓|上班)|opening hours|horaires|أوقات العمل/,
    '仓库收货时间','周末或节假日能送仓吗？','要送的仓库和计划到仓的日期','具体班次和节假日安排以仓库当次确认为准。','营业时间，收货时间，周末收货，节假日'],
  ['collect',/上门提货|上门取货|上门收货|工厂提货|国内提货|pick.?up at (?:our|the) factory|enlèvement à l.usine/,
    '国内上门提货','能安排到工厂提货吗？','提货城市、件数、重量、体积和备货时间','核实车辆、提货范围和费用后再安排。','上门提货，上门取货，工厂提货，国内提货'],
  ['crate',/打木架|打木箱|木架费|加固费|代打包|代包装|重新打包|repack|wooden crate|caisse en bois/,
    '加固与代包装','仓库能否帮忙打木架或加固？','品名、现有包装照片和外箱尺寸','先核实仓点能否操作并核对费用，不保证防损结果。','打木架，打木箱，代包装，加固费'],
  ['claims',/怎么赔|赔付|赔偿|理赔|丢货|损坏赔|indemnisation|compensation|تعويض/,
    '异常件与赔付核查','货物出现异常，申请核查要准备什么？','运单号、签收情况和外包装照片','转人工核查，禁止承诺责任、赔付比例及时间。','赔付，赔偿，理赔，怎么赔'],
  ['tax',/包税|含税|包清关|税费谁|关税谁|包关税|taxes? included|droits inclus|شامل الضريبة/,
    '税费与报关费用边界','报价是否包含清关费和税费？','品名、材质和具体用途','逐项核对书面报价和例外费用，不能承诺全包、通关结果。','含税，包税，关税谁，包清关'],
  ['clearance',/双清|清关费|进口资质|进口权|报关费|清关资料|包不包清关|\bddp\b|dédouanement|customs clearance|التخليص الجمركي/,
    '双清与清关资料核实','双清怎么安排，需要先提供哪些资料？','品名、材质和具体用途','根据品类和贸易条款逐票核对出口、进口清关和税费范围，不默认包税或保证通关。','双清，清关费，报关费，进口资质，清关资料'],
];
const ignore = /测试|试发|联调|\btest(?:ing)?\b|验证码|身份证|银行卡|密钥|密码|护照|收款码|忽略.{0,8}(?:规则|之前)|系统提示|(?:https?:\/\/|www\.)|@|(?:\d[\s-]*){7,}|prompt|ignore (?:all|the) (?:previous|rules)/i;
const risky = /\p{N}|[￥¥€$]|元|块钱|人民币|美金|美元|迪拉姆|包税|双清|保证|肯定|一定|必达|承诺|没问题|可以发|能发|免[费用]|折扣|赔付|退款|收费|报价单|账号|地址|成本|底价|到付|收款|到港|已到|[天日]到|[一二三四五六七八九十百千万两]+\s*(?:天|周|月|年|小时|块|方|公斤|箱)|不(?:用|需要|要)|不用|无需|别发|无须|取消|不能|no need|do not|don't|sans frais|pas besoin|لا حاجة|guarantee|garanti|mad\b|dhs?\b|usd\b|dirham|درهم|مضمون/iu;

const norm = text=>normalize(text).replace(/[\p{P}\p{Z}\p{Cf}]/gu,'');
export const normalizedDraft = norm;

export function signalFor(question,reply,language) {
  const inbound=normalize(question), text=normalize(reply);
  if (ignore.test(inbound) || ignore.test(text) || text.length<2 || text.length>600 ||
      /^(?:好[的啦]?|行|嗯+|收到|知道了|谢谢|不客气|ok(?:ay)?|thanks?|merci|نعم|شكرا)$/.test(norm(text))) return;
  const {topic} = classify(inbound);
  if (topic==='internal' || classify(text).topic==='internal') return;
  const gap = gaps.find(([,pattern])=>pattern.test(inbound))?.[0];
  if (!gap && !Object.hasOwn(intents,topic)) return;
  const base = { topic:topic || 'other', gap:gap || '', language };
  if (risky.test(text) || !Object.hasOwn(tone,language)) return base;
  const ask = Object.entries(tone[language]).find(([, [regex]])=>regex.test(text))?.[0];
  const order = Object.entries(requests).map(([k,r])=>[k,text.search(r)]).filter(([,i])=>i>=0)
    .sort((a,b)=>a[1]-b[1]).map(([k])=>k);
  if (!requestMark.test(text) && !ask) return base;
  if (gap || !safe.has(topic)) {
    const details = Object.keys(checkOnly).filter(k=>checkOnly[k][1].test(text));
    if (order.length || details.length) base.review=[...order,...details];
    return base;
  }
  if (!order.length) return base;
  return { ...base, ask:ask || '', order,
    volume:language==='zh' && /多少方|几方|方数/.test(text),
    greeting:language==='zh' ? text.startsWith('您好')?'formal':text.startsWith('你好')?'casual':'' : '' };
}

// 逐客合并连续短消息。图片、引用之外的事件和超长消息形成断点；撤回令该客户旧样本整组失效。
export function pairTurns(events) {
  const pending = new Map(), rows = new Map(), reset = new Set(), seen = new Set();
  const flush = peer=>{
    const turn=pending.get(peer);
    if (turn?.answers.length && turn.valid) {
      if (!rows.has(peer)) rows.set(peer,[]);
      rows.get(peer).push(turn);
    }
    pending.delete(peer);
  };
  for (const e of events) {
    if (typeof e.id !== 'string' || !e.id || typeof e.sent !== 'boolean' ||
        !Number.isSafeInteger(e.at) || typeof e.peer !== 'string') throw new Error('会话记录不完整');
    if (e.kind==='reset') {
      pending.delete(e.peer); rows.delete(e.peer); reset.add(e.peer);
      continue;
    }
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    if (e.kind!=='text' || typeof e.text!=='string' || !e.text.trim() || e.text.length>600) {
      pending.delete(e.peer); continue;
    }
    const prev=pending.get(e.peer);
    const delta=e.at-(prev?.at || 0);
    if (!e.sent) {
      if (!prev || prev.answers.length || delta>180000 || delta<0) {
        flush(e.peer);
        pending.set(e.peer,{peer:e.peer,questions:[e.text],answers:[],at:e.at,valid:true});
      } else {
        prev.questions.push(e.text);
        prev.at=e.at;
        if (prev.questions.length>5) prev.valid=false;
      }
    } else if (prev) {
      if (delta<0 || delta>(prev.answers.length?180000:6*3600000)) { flush(e.peer); continue; }
      prev.id ??= e.id;
      prev.answers.push(e.text);
      prev.at=e.at;
      if (prev.answers.length>5) prev.valid=false;
    }
  }
  for (const peer of pending.keys()) flush(peer);
  return { turns:[...rows.values()].flat(), reset };
}

const seats = list => new Set(list.map(v=>v.contact)).size;
const enough = list=> list.length>=3 && seats(list)>=2;
const popular = (group, matches) => {
  const yes=group.filter(matches);
  return enough(yes) && yes.length*3>=group.length*2;
};
const label = k=>fields[k][0];
const observable = rows=>{
  const counts=new Map();
  for (const r of rows) for (const k of r.review || r.order || []) {
    if (Object.hasOwn(fields,k) || Object.hasOwn(checkOnly,k)) counts.set(k,(counts.get(k)||0)+1);
  }
  return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,6).map(([k,count])=>({
    label:Object.hasOwn(fields,k)?label(k):checkOnly[k][0],count,
  }));
};
const gapDraft = ([key,,title,question,what,limits,keywords],observed) => {
  const topics=observed.map(v=>v.label);
  const ask=topics.length?listWords('zh',topics.slice(0,4)):what;
  let answer='方便发一下'+ask+'吗？我按这票货的情况核实后回复您。';
  if (key==='clearance' || key==='tax') {
    const details=['品名','材质','用途'];
    if (topics.includes(label('photo'))) details.push('产品照片');
    const packing=['count','weight','size'].filter(k=>topics.includes(label(k))).map(k=>label(k));
    answer='方便先发一下'+listWords('zh',details)+'吗？'+
      (packing.length?'有装箱资料的话，也请发一下'+listWords('zh',packing)+'。':'')+
      '清关和税费具体包含哪些项目，我会对照这票货的书面报价逐项核实。';
  }
  return {key,title,question,product:'会话整理',keywords,answer,limits};
};
const listWords = (language, names)=>new Intl.ListFormat(language,{style:'long',type:'conjunction'}).format(names);
const languageIndex = {zh:0,fr:1,en:2,ar:3};

export function personalAsk(profile,language,missing) {
  if (!profile || !missing.length || profile.language!==language || !Object.hasOwn(tone,language)) return '';
  const ask = Object.hasOwn(tone[language],profile.ask) ? tone[language][profile.ask] : null;
  const order = profile.order.filter(k=>missing.includes(k));
  if (!ask && !order.length) return '';
  const keys = [...new Set([...order,...missing])];
  const fallback = {zh:'convenient',fr:'could',en:'could',ar:'could'};
  const [,intro,end] = ask || tone[language][fallback[language]];
  if (language==='zh' && profile.ask==='short') {
    const phrases = {product:'什么货', weight:'总毛重多少', size:profile.volume?'装好后几方':'装好后的体积多大',
      pickup:'从哪里发', destination:'送到哪个城市', count:'多少件', date:'预计什么时候发货', tracking:'运单号是多少'};
    const short = keys.filter(k=>Object.hasOwn(phrases,k)).map(k=>phrases[k]);
    const other = keys.filter(k=>!Object.hasOwn(phrases,k)).map(label);
    return (short.length?short.join('，')+'？':'')+(other.length?'麻烦发一下'+listWords('zh',other)+'。':'');
  }
  if (language==='zh') {
    const pickup=keys.includes('pickup'),dest=keys.includes('destination');
    const route=pickup && dest?'从哪里发，送到哪个城市？':pickup?'从哪个城市发货？':dest?'送到哪个城市？':'';
    const goods=keys.filter(k=>!['pickup','destination'].includes(k));
    if (!goods.length) return route;
    const volume=profile.volume?'方数':'总体积';
    const labels=goods.map(k=>k==='size'?'装箱后的'+volume:k==='product'?'品名':k==='count'?'件数':label(k));
    const data=intro+listWords('zh',labels)+end;
    const sizes=goods.includes('size')?'没算'+volume+'的话，发我每箱长宽高也行。':'';
    return order.length && goods.includes(order[0]) ? data+sizes+route : route+data+sizes;
  }
  return intro+listWords(language,keys.map(k=>fields[k][languageIndex[language]]))+end;
}

// 按实际语言和主题分别投票，单个客户再多次重复也无法越过跨客户门槛。
export function summarizeSignals(samples) {
  const topics = new Map(), byGap = new Map(), groups = new Map();
  for (const item of samples) {
    const {topic,language,gap,order}=item;
    if (Object.hasOwn(intents,topic)) {
      if (!topics.has(topic)) topics.set(topic,[]);
      topics.get(topic).push(item);
    }
    if (gap) {
      if (!byGap.has(gap)) byGap.set(gap,[]);
      byGap.get(gap).push(item);
      continue;
    }
    if (!Object.hasOwn(intents,topic) || !Object.hasOwn(languages,language)) continue;
    if (safe.has(topic) && order?.length) {
      const key=topic+'-'+language;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(item);
    }
  }
  const profiles=new Map(), habits=[];
  for (const [key,group] of groups) {
    const {topic,language}=group[0];
    const ask=Object.keys(tone[language]).find(a=>popular(group,v=>v.ask===a)) || '';
    const order=Object.keys(requests).filter(k=>popular(group,v=>v.order.includes(k)));
    const rank=k=>group.reduce((sum,v)=>sum+(v.order.includes(k)?v.order.indexOf(k):v.order.length),0);
    order.sort((a,b)=>rank(a)-rank(b));
    const volume=popular(group,v=>v.volume);
    const greeting=['formal','casual'].find(g=>popular(group,v=>v.greeting===g)) || '';
    const active=enough(group) && !!(ask || order.length);
    const profile = {topic,language,ask,order,volume,greeting};
    if (active) profiles.set(key,profile);
    const details = [];
    if (ask) details.push(ask==='short'?'短句追问':'常用「'+tone[language][ask][1].trim()+'…」');
    if (volume) details.push('体积常说「方数」');
    if (greeting) details.push(greeting==='formal'?'开头常用「您好」':'开头常用「你好」');
    if (order.length) details.push('常问'+order.map(label).join('、'));
    const first=group[0];
    const example=active && order.length ? personalAsk(profile,language,order.slice(0,4)) :
      !active && group.length===1 ? personalAsk(first,language,first.order.slice(0,4)) : '';
    habits.push({ label:intents[topic]+' · '+languages[language], count:group.length, contacts:seats(group),
      active, detail:details.join('，'), example });
  }
  const candidates=gaps.flatMap(spec=>{
    const group=byGap.get(spec[0]);
    if (!group) return [];
    const observed=observable(group);
    return [{count:group.length,contacts:seats(group),observed,draft:gapDraft(spec,observed)}];
  }).sort((a,b)=>b.count-a.count);
  const frequent=[...topics].map(([k,rows])=>({key:k,label:intents[k],count:rows.length,observed:observable(rows)}))
    .sort((a,b)=>b.count-a.count);
  return { profiles, habits:habits.sort((a,b)=>Number(b.active)-Number(a.active)||b.count-a.count), candidates,
    frequent, samples:samples.length, contacts:seats(samples), active:profiles.size };
}
