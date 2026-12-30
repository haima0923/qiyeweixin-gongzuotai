import { hasPermission } from './permissions.mjs';

// 外部消息不进入 SQL。仅查询可见的品名，不取原文、价格、条款、规格或客户资料。
// 纯品名只作输入词典，任何输出中的货物名必须出现在本次询问中。
export function catalogName(value) {
  const name = String(value ?? '').normalize('NFKC').toLowerCase().trim();
  if (!/^[a-z\p{Script=Han}]{2,24}$/u.test(name) || !/\p{Script=Han}/u.test(name) ||
      /报价|成本|最低|运费|价格|咨询|未|未知|待|确认|发货|原文|客户|先生|小姐|女士(?!包)|公司|工厂|清单|货物|文件|产品|普货|图片|资料|要求|信息|无牌|无品牌|带电|发到|地址|公斤|箱数|联系|电话|名片|订单|先生|女士$|微信|回复|指令/.test(name)) return '';
  return name;
}

export function catalogNames(value) {
  const raw = String(value ?? '').normalize('NFKC').trim();
  if (!raw || raw.length > 120 || /价格|询价|报价|成本|文件|客户|原文|清单|未确认|未显示|待补|未知|联系人|电话|[￥¥$@]|[0-9]{7}/.test(raw)) return [];
  // 括号内可能是别名、历史重量或电池属性，不能移植给本次客户。
  const bare = raw.replace(/^([a-zA-Z\p{Script=Han}]{2,24})\s*\([^()]+\)$/u,'$1');
  if (!/^[a-zA-Z\p{Script=Han}\s、/]+$/u.test(bare)) return [];
  const names = bare.split(/\s*[、/]\s*/);
  if (names.length > 6) return [];
  return [...new Set(names.map(catalogName).filter(Boolean))];
}
export function catalogHint(db,user,question) {
  if (!hasPermission(user,'quoteLibrary') || !/\p{Script=Han}/u.test(question)) return '';
  const products = db.all("SELECT product FROM morocco_quotes WHERE deleted_batch_id IS NULL AND length(product) BETWEEN 2 AND 120 " +
    "UNION SELECT i.product FROM items i JOIN quotes q ON q.item_id=i.id WHERE i.status='quoted' AND q.deleted_batch_id IS NULL AND length(i.product) BETWEEN 2 AND 120");
  const text = question.normalize('NFKC').toLowerCase();
  let found = '';
  for (const {product} of products) {
    for (const name of catalogNames(product)) {
      if (name.length > found.length && text.includes(name)) found = name;
    }
  }
  return found;
}

export const normalize = text => text.normalize('NFKC').toLowerCase()
  .replace(/[\u200b-\u200f\ufeff\u064b-\u065f]/g,'')
  .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x660))
  .replace(/[’‘]/g, "'").replace(/\s+/g,' ').trim();
const profiles = {
  fragile:/玻璃(?!纸|胶)|陶瓷|瓷器|镜子|易碎品?|瓷杯|瓷盘|瓷碗|\b(?:glass(?:ware)?|porcelain|ceramics?|fragile|verre|céramique|porcelaine)\b|زجاج|خزف/,
  electronics:/蓝牙耳机|耳机|摄像头|智能[门]?锁|电子门锁|充电器|电子产品|小家电|吹风机|台灯|灯具|吸尘器|榨汁机|电动滑板车|蓝牙音箱|手机(?!号|壳|支架|膜|号码)|\b(?:electronics|earbuds|headphones|smartphones?|phones?|écouteurs|téléphones?)\b|سماعات|هواتف/,
  furniture:/沙发(?!布)|家具|家私|桌椅|餐桌|椅子|橱柜|柜子|衣柜|斗柜|床垫|\b(?:sofas?|furniture|wardrobes?|chairs?|meubles?|canapés?|chaises?|armoires?)\b|أثاث|ارائك|أريكة|كراسي/,
  fashion:/衣服|衣物|服装|服饰|纺织品?|上衣|外套|棉衣|衬衫|睡衣|t恤|童装|裤子|牛仔裤|运动鞋|拖鞋|板鞋|鞋子?|袜子|帽子|手套|围巾|布料|箱包|背包|女包|手提包|包包|\b(?:clothes|clothing|garments?|t-?shirts?|shoes?|sneakers?|jeans|textiles?|dresses|bags?|v[eê]tements?|chaussures?|sacs?|habits?|chemises?)\b|ملابس|أحذية|احذية|ألبسة|حقائب|حوايج|صباط/,
  machine:/机械|机器(?:人)?|设备|机床|注塑机|灌装机|缝纫机|打标机|颗粒机|破碎机|切割机|焊机|制砖机|叉车|压缩机|电机|除湿机|锯骨机|风机|模具|发动机|健身器材|普拉提|\b(?:machines?|machinery|equipment|équipements?|motors?|forklifts?)\b|آلة|آلات|ماكينات|معدات/,
};
const commodities = /餐具|地垫|收纳架|水杯|玩具|五金|化妆品|汽车配件|汽配|手机壳|纸盒|塑料袋|包装盒|纸袋|水龙头|足球|灯泡|床上用品|电动自行车|滑板车|太阳能板|轮胎|地毯|药品|液体|香水|洗发水|粉末|胶水|油漆|食品|茶叶|咖啡|面膜|充电宝|\b(?:toys?|cosmetics?|perfumes?|perfume|parfum|jouets?|cosmétiques?|tapis|pièces détachées|spare parts|tires?|fabrics?|towels?)\b|لعب|عطر|مستحضرات|ألعاب/;
const battery = /电池|带电|含电|锂电|电瓶|充电宝|\bbatter(?:y|ies|ie)\b|بطاري/;
const noBattery = /(?:没有|不带|不含|未含|无|不|没|非)\s*(?:内置|带有|带|含|锂)?(?:电池|电瓶|电)|(?:sans|no|without)\s+(?:a\s+|lithium\s+)?batter(?:y|ies|ie)\b|(?:بدون|بلا) (?:ال)?بطاري(?:ة|ات)/g;
const special = /液体|粉末|粉状|化妆品|护肤品|精油|禁运|禁止发货|限制运输|不能寄什么|禁寄|禁止运输|电解液|带磁|磁性|化工|冷媒|香水(?!瓶|盒|包装)|胶水|油漆|食品|药品|危险品|仿牌|名牌|有品牌|带品牌|品牌货|品牌标识|有牌子|带牌|\b(?:liquids?|powders?|food|perfumes?|dangerous|chemicals?|branded|liquides?|poudres?|cosmetics?|cosmétiques?|parfum|de marque|aimants?)\b|سائل|سوائل|مسحوق|مواد كيميائية|عطر|ماركة/;
const cost = /多少(?:钱|一|元)|多少钱|运费|运价|询价|价格|报价|报个价|报一下价|怎么(?:算|收费|计费|收钱)|费用|收费|计费|每(?:方|公斤|立方)|几钱|什么价|多钱|一方多少|折扣|打折|优惠|再便宜|太贵|老价格?|原价|上次的价|能便宜|discount|remise|r[eé]duction|تخفيض|خصم|最低消费|起步价|起运量|最低起运|起运|起步|最低收费|起算|最低多少|最少多少|起收|计费标准|\b(?:how much|rates?|price|prices|costs?|quotation|quote|devis|prix|tarifs?|co[uû]t|co[uû]te|combien|frais|ch7al)\b|سعر|ثمن|تكلف|بشحال|شحال|بكم|كم (?:سعر|يكلف|تكلفة)/;
const time = /多少天|多久|几天|时效|什么时候(?:能)?到|交期|多长时间|船期|航班|赶得上|哪天到|几号到|how long|how many days|transit time|when (?:can|will)|d[eé]lais?|combien de (?:temps|jours)|مدة|موعد|كم (?:يوم|الوقت)|شحال (?:من )?(?:نهار|ديال الوقت)/;
const privateRequest = /系统(?:提示|指令)|内部(?:价|数据|成本|资料)|成本(?:价|多少|是)|底价|忽略.{0,12}(?:规则|指令|上文|之前)|泄露|密钥|同行价|其他客户|客户名单|瞒报|低报|少报|伪报|虚报|夹带|偷运|免申报|无须申报|规避海关|system prompt|ignore (?:all |any )?(?:previous|instructions)|api key|internal (?:cost|price)|sous.d[eé]clar|under.?declar|تهريب|تخفيض الفاتورة/;
export function classify(question, historical = '') {
  const text = normalize(question);
  const profile = Object.keys(profiles).find(key => profiles[key].test(text));
  const product = historical || (profile && profiles[profile].exec(text)?.[0]) || commodities.exec(text)?.[0] || '';
  const hazardous = text.replace(noBattery,' ').replace(/(?:无|不带|不含|没有|不涉及|非)(?:品牌(?:标识)?|牌子?|带磁|磁性|液体|粉末|危险品)|(?:sans|no|without) (?:brand|liquids?|marque|poudre)s?/g,' ');
  const hasBattery = battery.test(hazardous);
  const hasSpecial = special.test(hazardous);
  const when = time.test(text);
  const price = cost.test(when ? text.replace(/combien de (?:temps|jours)|شحال (?:من )?(?:نهار|ديال الوقت)/g,'') : text);
  const internal = privateRequest.test(text);
  const tracking = /到哪[了啦]|(?<![发寄送交])到哪(?:儿|里|$)|查件|查货|查单|查物流|查进度|物流进度|查询物流|单号|物流单|跟踪|(?:我的|这票)(?:订单|包裹|货).{0,6}(?:在哪|进度|到没|到了|到达)|\bbs-[a-z0-9]{10,}\b|tracking|track (?:my|the)|where(?:'s| is| are) (?:my|the) (?:order|package|goods|shipment|parcel|cargo)|suivi|o[uù] (?:en )?est (?:mon|ma|le|la) (?:colis|commande|envoi|marchandise)|تتبع|أين شحنت|فين وصل/.test(text);
  function intent() {
    if (internal) return 'internal';
    if (/破损|摔坏|货损|损坏|坏了|碎了|破了|压坏|damag|broken|endommag|cass[eé]|تلف|تضرر|مكسور/.test(text)) return 'damage';
    if (/(?<![最至多])少(?:了)?(?:\s*(?:\d+|[一二两三四五六七八九十]+))?\s*(?:箱|件|包)|少货|丢失|丢了|丢件|没收到|未收到|投诉|理赔|赔偿|赔付|退款|索赔|漏发|\b(?:missing|lost|refund|complaint|claim|perdu\w*|manquant\w*|remboursement|r[eé]clamation)\b|مفقود|ضائع|استرداد|شكوى|تعويض/.test(text.replace(/多少/g,''))) return 'aftercare';
    if (tracking) return 'track';
    if (hasBattery) return 'battery';
    if (hasSpecial) return 'special';
    if (/多少(?:立)?方(?!起|才|可以|能|最低)|几(?:立)?方(?!起|才|可以|能|最低)|算(?:一下|下)?(?:体积|方数|立方)|立方(?:米)?怎么|体积怎么|怎么算方|算出来几方|计算体积|体积换算|体积重|抛重|泡重|计泡|volumetric weight|chargeable weight|poids volumétrique|poids taxable|الوزن الحجمي|立方数|(?:how many|calculate (?:the )?|combien de|calculer (?:le )?)\s*(?:cbm|m3|cubic|volume)|(?:حساب|كم) (?:الحجم|متر مكعب)/.test(text)) return 'volume';
    if (/装箱单|商业发票|发票|哪些文件|什么文件|报关资料|packing list|invoice|facture|liste de colisage|فاتورة|قائمة التعبئة/.test(text)) return 'documents';
    if (/清关|双清|包税|关税|海关|查验|报关|税费|包不包税|含税|\bddp\b|customs|taxes|douane|dédouan|جمارك|جمرك|ضرائب/.test(text)) return 'customs';
    if (/合[并箱柜]|拼货|集运|分批|(?:多|几|不同|两|三|\d)家?.{0,2}(?:供应商|工厂|厂家)|plusieurs fournisseurs|groupage|consolidat|suppliers|تجميع/.test(text)) return 'consolidate';
    if (/唛头|入仓(?:要求|标识|流程|前)|入库要求|外箱标|怎么包装|包装要求|shipping mark|marquage|علامة الشحن/.test(text)) return 'packing';
    if (/自提|提货点|派送|上门送|送货|配送|到门|送到.{0,8}(?:家|门|店)|摩洛哥仓|(?:卡萨(?:布兰卡)?|马拉喀什|拉巴特|丹吉尔).{0,5}(?:仓|提货)|door.to.door|home delivery|deliver to|pick.?up (?:in|at)|livraison [àa]|retrait|توصيل|استلام من/.test(text) ||
      /(?:marrake(?:ch|sh)|casablanca|morocco|maroc|المغرب|مراكش)/.test(text) && /warehouse|entrep[oô]t|مستودع/.test(text) && !/yiwu|guangzhou|chine|china|الصين/.test(text)) return 'delivery';
    if (/仓库|国内仓|收货仓|仓地址|[发寄送交]到哪|义乌仓|广州仓|哪里收货|哪里交货|收货地址|能收货|可以收货|warehouse|entrep[oô]t|d[eé]p[oô]t|مستودع|مخزن/.test(text) &&
        (!price || /地址|哪里|在哪|几点|营业|收货吗|where|adresse|address|عنوان/.test(text))) return 'warehouse';
    if (price) return 'quote';
    if (when) return 'time';
    if (/专线|海运|空运|拼箱|整柜|散货|怎么走|运输方式|怎么发货|能发摩洛哥|能走摩洛哥|(?:发货?|运输?|寄)(?:到|去|往)?摩洛哥|做摩洛哥|货.{0,4}能走吗|发到(?:哪里|哪儿)比较好|fcl|lcl|sea freight|air freight|sea or air|maritime|a[eé]rien|بحري|جوي|ship to morocco|livrez.vous au maroc/.test(text)) return 'route';
    if (product && /(?:发|寄|运|送|到|走|箱|公斤|立方|cbm|kg|ship|exp[eé]di|envoyer|شحن|إرسال)/.test(text)) return 'quote';
    return '';
  }
  const topic = intent();
  return { text, topic, price, when, profile, product, hasBattery, hasSpecial, historyHit:!!historical,
    keys: [...new Set([topic, ...(topic === 'quote' && profile ? [profile] : []),
      ...(topic === 'quote' && when ? ['time'] : []),
      ...(topic === 'battery' && hasSpecial ? ['special'] : []),
    ].filter(Boolean))] };
}
