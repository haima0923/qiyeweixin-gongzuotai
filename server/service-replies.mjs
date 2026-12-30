import { fields, supplied } from './service-questions.mjs';
import { library, originalKey } from './service-library.mjs';
import { personalAsk } from './service-patterns.mjs';

const origins = /义乌|广州|深圳|东莞|宁波|佛山|温州|杭州|上海|青岛|厦门|中山|金华|北京|汕头|泉州|苏州|绍兴|天津|成都|南京|济南|武汉|重庆|南通|台州|江门|无锡|郑州|临沂|yiwu|guangzhou|canton\b|shenzhen|ningbo|shanghai|dongguan|foshan|hangzhou|qingdao|xiamen|beijing|wenzhou|ييوو|إيوو|ايوو|كوانزو|غوانغتشو|شنغهاي|غوانزو|كوانجو/;
const destinations = /卡萨(?:布兰卡)?|马拉喀什|马拉喀[斯施]|丹吉尔|拉巴特|菲斯|非斯|阿加迪尔|盖尼特拉|梅克内斯|得土安|索维拉|乌季达|胡里卜盖|卡萨布兰加|\b(?:casa(?:blanca)?|marrake(?:ch|sh)|rabat|tang(?:er|ier|iers)|agadir|f[eè]s|mekn[eè]s|k[eé]nitra|oujda|khouribga|t[eé]touan|essaouira|safi|mohammedia|nador|el jadida)\b|الدار البيضاء|كازا|مراكش|طنجة|الرباط|أكادير|فاس|القنيطرة|مكناس|تطوان|وجدة/;
const pickupWarehouse = /马拉喀什|马拉喀[斯施]|marrake(?:ch|sh)|مراكش/;
const otherPickup = /自提|提货点|仓.{0,4}提货|[有去]仓|仓库|仓地址|retrait|pick.?up|warehouse|entrep[oô]t|مستودع/;
const modes = ['zh','fr','en','ar'];

function present(facts) {
  const {text,product,hasBattery} = facts;
  const given = supplied(text.replace(/(?:多少钱|价格|收费|单价)\s*(?:一|1)(?:个?方|公斤|千克|kg|箱|件)|(?:一|1)(?:个?方|公斤|千克|kg|箱|件)\s*(?:多少钱|什么价|怎么收费)/g,''),[]);
  if (product) given.add('product');
  if (/净重|裸重|不含包装|net weight|poids net|الوزن الصافي/.test(text) &&
      !/毛重|含包装重|gross weight|poids brut|الوزن الإجمالي/.test(text)) given.delete('weight');
  if (!given.has('size') || !/[×*]|\d\s*x\s*\d/.test(text) ||
      /\d\s*(?:mm|cm|m\b|米|公分|cbm|立方|个?方|m3|سم|متر|م3)/.test(text)) given.add('sizeUnit');
  if (origins.test(text)) given.add('pickup');
  if (destinations.test(text)) given.add('destination');
  if (hasBattery || /无电池|不带电|不含电|没有电池|sans batterie|no batter|without batter|بدون بطار/.test(text)) given.add('powered');
  if (hasBattery && /(?:\d+|[一二两三四五六七八九十]+)\s*(?:块|节|组)(?:[，、,。 .]|$)/.test(text)) given.add('batteries');
  if (given.has('photo') && /包装|外箱|packaging|carton|emballage|تغليف/.test(text)) given.add('protection');
  if (given.has('photo') && /破损|受损|货损|damage|dégât|ضرر/.test(text)) given.add('damagePhoto');
  if (given.has('date') || /昨天|前天|上周|yesterday|hier|أمس/.test(text)) given.add('shipped');
  if (given.has('date') && /希望|要求|之前|前到|by (?:next|tomorrow)|avant le|قبل/.test(text)) {
    given.add('arrival');
    given.delete('date');
  }
  return given;
}

// 只接受一组、单位清晰的外箱数据。没有写明每箱相同时不推算总量。
export function measuredVolume(text) {
  const dimensions = [...text.matchAll(/(\d+(?:\.\d+)?)\s*[×x*]\s*(\d+(?:\.\d+)?)\s*[×x*]\s*(\d+(?:\.\d+)?)\s*(厘米|公分|毫米|米|cm\b|mm\b|m\b|سم|متر)/gi)];
  if (dimensions.length !== 1 || (text.match(/[×*]|(?<=\d\s?)x(?=\s?\d)/gi) || []).length !== 2 ||
      /[0-9],[0-9]|[.]\d+箱|[-~至到]\s*[0-9.]+\s*[×x*]|(?:\d|[一两二三四五六七八九十])\s*(?:种|批|组)|不同|不一样|多种|分别|混装|mixed|diff[eé]rent|مختلف/.test(text)) return;
  const [,a,b,c,unit] = dimensions[0];
  const divisor = ['cm','厘米','公分','سم'].includes(unit) ? 100 : ['mm','毫米'].includes(unit) ? 1000 : 1;
  const sides = [a,b,c].map(n=>Number(n)/divisor);
  if (sides.some(side => !Number.isFinite(side) || side < 0.001 || side > 20)) return;
  const boxes = [...text.matchAll(/(\d+)\s*(?:箱|cartons?|boxes|box|صناديق|كراتين)/gi)];
  const single = /每箱|单箱|每个箱|每件|同规格|一样大|each|per (?:carton|box)|chacun|par carton|كل (?:صندوق|كرتون)/.test(text);
  const count = boxes.length === 1 && (single || boxes[0][1]==='1') ? Number(boxes[0][1]) : 0;
  const volume = sides[0]*sides[1]*sides[2];
  if (volume < 0.000001 || count > 100000) return;
  const round = value => String(Number(value.toFixed(6)));
  return { each:round(volume), count, total: count ? round(volume*count) : null };
}

function volumeReply(text, say) {
  const v = measuredVolume(text);
  if (!v) return say(
    '按外箱长、宽、高（厘米）相乘再除以一百万，得到每箱立方数。相同规格乘箱数，不同规格分别算后相加。',
    'Multipliez la longueur, la largeur et la hauteur du carton en cm, puis divisez par un million pour obtenir les m³. Multipliez par le nombre de cartons identiques et additionnez les volumes de chaque format.',
    'Multiply the outer length, width and height in cm, then divide by one million for cubic metres per carton. Multiply by the number of identical cartons and add up the different sizes.',
    'اضربوا طول الكرتون الخارجي في عرضه وارتفاعه بالسنتيمتر، ثم اقسموا الناتج على مليون للحصول على الحجم بالمتر المكعب. اضربوا حجم كل مقاس في عدد الكراتين المماثلة ثم اجمعوا النتائج.');
  if (!v.count) return say(
    '这组外箱尺寸对应约 ' + v.each + ' 立方米。若有多箱，请按相同规格分别告诉我箱数，方便算总量。',
    'Ces dimensions correspondent à environ ' + v.each.replace('.',',') + ' m³. Pour le total, précisez le nombre de cartons de chaque format.',
    'Those dimensions give about ' + v.each + ' m³. For a shipment total, please confirm the carton count for each size.',
    'الحجم لهذه الأبعاد نحو ' + v.each + ' م³. لحساب الإجمالي يرجى تأكيد عدد الكراتين لكل مقاس.');
  const units = v.count > 1;
  return say(
    '按这组外箱尺寸，每箱约 ' + v.each + ' 立方米' + (units ? '，' + v.count + ' 箱合计约 ' + v.total + ' 立方米。' : '。') + '实际计费还需核对包装和运输方式。',
    'D’après ces dimensions, le volume est d’environ ' + v.each.replace('.',',') + ' m³ par carton' + (units ? ', soit ' + v.total.replace('.',',') + ' m³ pour ' + v.count + ' cartons.' : '.') + ' La base de facturation reste à confirmer.',
    'These dimensions give about ' + v.each + ' m³ per carton' + (units ? ', or ' + v.total + ' m³ for ' + v.count + ' cartons.' : '.') + ' The billing basis still needs checking.',
    'حسب الأبعاد المذكورة، حجم الكرتون نحو ' + v.each + ' م³' + (units ? '، والإجمالي لنفس المقاس نحو ' + v.total + ' م³ لعدد ' + v.count + ' كرتوناً.' : '.') + ' ويبقى أساس احتساب الأجرة بحاجة إلى تأكيد.');
}

const manualTips = {
  quote:'运价需审核', time:'核实班次和时效', battery:'先审电池资料', special:'先核实承运条件',
  damage:'转人工核查货损', aftercare:'转人工处理售后', track:'按单核实进度',
  warehouse:'发货前核实地址', delivery:'核实自提点或派送范围', consolidate:'核实合仓安排和费用',
  packing:'核对当次入仓标识', customs:'逐项核对书面报价', documents:'按货物核对单证',
  route:'按货物核实运输方式', volume:'仅估算包装体积',
};

export function composeReply(facts, sources, language, alternate = false, style) {
  const i = modes.indexOf(language);
  const {topic,text,profile,price,when,hasSpecial} = facts;
  const primary = sources.find(r => originalKey(r) === topic);
  if (i < 0 || !primary) return;
  const say = (...words) => words[i];
  const used = [primary];
  const include = key => {
    const row = sources.find(r => originalKey(r) === key);
    if (row && !used.includes(row)) used.push(row);
    return !!row;
  };
  const given = present(facts);
  const missing = [];
  const need = (...keys) => keys.map(k => k==='size' && given.has(k) ? 'sizeUnit' : k)
    .filter(k => !given.has(k) && !missing.includes(k)).forEach(k => missing.push(k));
  let intro = '', end = '', enough = '', trackingLink = false;
  const outside = /法国|巴黎|英国|美国|德国|西班牙|加拿大|意大利|葡萄牙|土耳其|阿尔及利亚|埃及|突尼斯|沙特|阿联酋|荷兰|澳大利亚|墨西哥|俄罗斯|越南|泰国|日本|韩国|新加坡|迪拜|\b(?:france|paris|usa|uk|canada|germany|spain|italy|tunisia|algeria|egypt|dubai)\b|(?:摩洛哥|卡萨|马拉喀什).{0,6}(?:到|回|至|往|寄|发往)(?:广州|中国|国内|义乌)|(?:from morocco to china|du maroc (?:en|vers la) chine|من المغرب إلى الصين)/.test(text);
  const outbound = say('请先别发货，等我核实运输条件。','Merci d’attendre la vérification des conditions avant l’envoi.','Please wait for confirmation before shipping.','يرجى انتظار تأكيد شروط النقل قبل الإرسال.');
  const pricing = say('我再按这票货核价。','Je vérifierai ensuite le tarif pour cet envoi.','I’ll check the rate for this shipment.','سأراجع سعر هذه الشحنة بعد ذلك.');
  const verify = say('我先核实这票货的具体安排，再回复您。','Je vérifierai les modalités de cet envoi et reviendrai vers vous.','I’ll check the details for this shipment and get back to you.','سأراجع تفاصيل هذه الشحنة وأرد عليكم.');
  switch (topic) {
    case 'quote': {
      if (/折扣|打折|优惠|再便宜|太贵|老价格?|原价|上次的价|能便宜|discount|remise|r[eé]duction|تخفيض|خصم/.test(text)) {
        intro = say('我可以帮您重新核价。这票货的货量、包装或交货要求有变化吗？',
          'Je peux faire revérifier le devis. Le volume, l’emballage ou les modalités de livraison ont-ils changé ?',
          'I can ask for a fresh quote. Have the quantity, packaging or delivery requirements changed?',
          'يمكنني طلب مراجعة السعر. هل تغيرت الكمية أو طريقة التغليف أو متطلبات التسليم؟');
        break;
      }
      need('product','count','weight','size','pickup','destination');
      if (profile && include(profile)) {
        if (profile === 'machine') {
          need('purpose');
          if (!given.has('powered') && !/油液|冷媒/.test(text)) end = say('如含电池、油液或冷媒，也请说明。','Précisez aussi la présence éventuelle de batteries, d’huile ou de fluide frigorigène.','Please flag any batteries, oil or refrigerant.','يرجى ذكر أي بطاريات أو زيوت أو سائل تبريد.');
        }
        if (profile === 'fashion' && !/牌|品牌|brand|marque|علامة/.test(text)) {
          end = say('有品牌标识的话也请告诉我。','Merci aussi de signaler toute marque visible.','Please also mention any visible brand labels.','يرجى أيضاً ذكر أي علامة تجارية ظاهرة.');
        }
        if (profile === 'furniture') need('packaging');
        if (profile === 'fragile') need('protection');
        if (profile === 'electronics') need('powered');
      }
      if (when && include('time')) {
        need('date');
        end = say('运费和预计时效我一起核实。','Je vérifierai le tarif et le délai estimatif.','I’ll check the rate and estimated transit time together.','سأراجع التكلفة والمدة التقديرية معاً.');
      }
      if (/怎么算|计费|收费|怎么算钱|calcul|charged|calculated|تحسب/.test(text)) intro = say(
        '运费要结合货物、包装后的重量体积和线路来核算。','Le tarif dépend de la marchandise, du poids et du volume emballés ainsi que du trajet.',
        'Rates depend on the goods, packed weight and volume, and route.','تعتمد التكلفة على نوع البضاعة والوزن والحجم بعد التغليف وخط الشحن.');
      if (!end && !intro) end = pricing;
      enough = when ? end : say('这些资料可以先用来核价。我核对运输方案和费用后再回复您。','Merci pour ces précisions. Je vais vérifier le mode de transport et le tarif pour cet envoi.','Thanks for the details. I’ll check the transport options and rate for this shipment.','شكراً على التفاصيل. سأراجع خيارات النقل والتكلفة لهذه الشحنة.');
      break;
    }
    case 'time':
      need('pickup','destination','date');
      end = say('我帮您核对班次和预计时效。','Je vérifierai les départs possibles et le délai estimé.','I’ll check available departures and estimated transit time.','سأراجع مواعيد الانطلاق والمدة المتوقعة.');
      break;
    case 'battery':
      need('batteryType','capacity','batteries','installed','photo');
      if (hasSpecial && include('special')) need('composition','packaging');
      end = outbound;
      break;
    case 'special':
      need('product','photo','packaging');
      if (/液体|粉末|香水|化工|油漆|胶水|liquid|powder|poudre|parfum|perfume|سائل|مسحوق/.test(text)) need('composition');
      else need('material');
      end = outbound;
      break;
    case 'warehouse': {
      const yiwu = /义乌|yiwu|ييوو|إيوو|ايوو/.test(text);
      const gz = /广州|guangzhou|canton\b|كوانزو|غوانزو|غوانغتشو/.test(text);
      const other = given.has('pickup') && !yiwu && !gz;
      intro = yiwu && !gz ? say('义乌仓可以收货。','Notre entrepôt de Yiwu peut réceptionner des marchandises.','Our Yiwu warehouse can receive goods.','يمكن استقبال البضائع في مستودع ييوو.') :
        gz && !yiwu ? say('广州仓可以收货。','Notre entrepôt de Guangzhou peut réceptionner des marchandises.','Our Guangzhou warehouse can receive goods.','يمكن استقبال البضائع في مستودع غوانزو.') :
        say('国内可以送到义乌仓或广州仓。','En Chine, nous réceptionnons les marchandises à Yiwu et à Guangzhou.','In China, our warehouses in Yiwu and Guangzhou receive goods.','نستقبل البضائع في مستودعينا في ييوو وغوانزو بالصين.');
      end = other ? say('您提到的城市需要另行核实收货安排。','Pour la ville indiquée, la réception est à confirmer.','I’ll check receiving options in the city you mentioned.','سأتحقق من إمكانية الاستلام في المدينة المذكورة.') :
        yiwu !== gz ? say('发货前我先帮您核对当前收货地址和入仓标识。','Je vais vérifier l’adresse et le marquage à utiliser avant votre envoi.','I’ll confirm the current address and carton markings before you dispatch.','سأتحقق من العنوان الحالي وعلامات الطرود قبل الإرسال.') :
        say('您想送到哪个仓？寄出前我帮您确认地址和入仓标识。','Quel entrepôt préférez-vous ? Je vérifierai l’adresse et le marquage avant l’envoi.','Which warehouse do you prefer? I’ll confirm the address and markings before dispatch.','أي المستودعين تفضلون؟ سأتحقق من العنوان وعلامات الطرود قبل الإرسال.');
      break;
    }
    case 'delivery': {
      const another = otherPickup.test(text) && given.has('destination') && !pickupWarehouse.test(text);
      if (another) {
        intro = say('目前能确认的自提点在马拉喀什。您提到的城市是否能自提、怎么交货，我需要另核实。','Le retrait est possible à Marrakech. Je dois vérifier les options dans la ville que vous indiquez.','Pickup is available in Marrakech. I’ll check the handover options in the city you mentioned.','الاستلام متاح في مراكش. سأتحقق من خيارات التسليم في المدينة التي ذكرتموها.');
        break;
      }
      if (otherPickup.test(text)) {
        intro = say('摩洛哥可以在马拉喀什仓库自提。前往前请先核对地址和提货安排。','Le retrait est possible à notre entrepôt de Marrakech. Merci de confirmer l’adresse et les modalités avant de vous déplacer.','Pickup is available at our Marrakech warehouse. Please confirm the address and collection arrangements before visiting.','يمكن الاستلام من مستودعنا في مراكش. يرجى تأكيد العنوان وترتيبات الاستلام قبل التوجه إليه.');
        if (!/派送|送货|到门|上门|livraison|delivery|توصيل/.test(text)) break;
      }
      need('destination','product','size');
      end = say('送货上门的范围和费用要按这票货核实。','La zone desservie et les frais de livraison à domicile sont à vérifier pour cet envoi.','Door delivery coverage and fees need to be checked for this shipment.','يجب التحقق من نطاق التوصيل وتكلفته لهذه الشحنة.');
      break;
    }
    case 'consolidate':
      need('suppliers','count','date');
      end = say('我先核对收货仓、统一标识和合并出运安排，再请供应商发货。','Je vérifierai l’entrepôt, le marquage commun et le groupage avant les envois des fournisseurs.','I’ll check the warehouse, shared markings and consolidation options before the suppliers dispatch.','سأراجع المستودع والعلامة الموحدة وخيارات التجميع قبل إرسال الموردين للبضائع.');
      break;
    case 'packing':
      intro = say(primary.answer,'Préparez le nombre de cartons, leurs dimensions et le poids brut par produit. Signalez les articles fragiles ou hors format et confirmez le marquage et l’entrepôt avant l’envoi.','List carton counts, dimensions and gross weight by product. Please flag fragile or oversized goods and confirm the warehouse and carton markings before dispatch.','جهزوا عدد الكراتين وأبعادها ووزنها الإجمالي لكل صنف. يرجى ذكر أي بضاعة قابلة للكسر أو كبيرة الحجم وتأكيد المستودع وعلامات الطرود قبل الإرسال.');
      break;
    case 'customs':
      intro = say('出口和进口清关、税费、仓储及派送要逐项看书面报价，查验等额外费用也需单独核实。','Le devis écrit doit préciser le dédouanement au départ et à l’arrivée, les taxes, le stockage et la livraison. Les éventuels frais de contrôle sont à vérifier.','We’ll need to check the written quote for export and import clearance, taxes, storage and delivery. Any inspection charges need separate confirmation.','نحتاج لمراجعة العرض المكتوب لكل من التخليص عند التصدير والاستيراد والضرائب والتخزين والتوصيل، والتحقق من رسوم الفحص على حدة.');
      need('product','material','purpose');
      break;
    case 'documents':
      intro = say(primary.answer,'Préparez par produit la matière, l’usage, la quantité, la valeur, le poids, les dimensions et des photos. La facture, la liste de colisage et les autres documents sont à vérifier selon l’envoi.','Please list each item, its material, use, quantity, value, weight and packed dimensions, with photos. Invoice, packing list and other document requirements depend on this shipment.','يرجى تجهيز اسم كل صنف ومادته واستخدامه وكميته وقيمته ووزنه وأبعاد التغليف مع الصور. تختلف متطلبات الفاتورة وقائمة التعبئة وباقي المستندات حسب الشحنة.');
      break;
    case 'volume':
      if (/体积重|抛重|泡重|计泡|volumetric weight|chargeable weight|poids volumétrique|poids taxable|الوزن الحجمي/.test(text)) {
        intro = say('空运计费要核对实际毛重和体积重，换算系数要看具体渠道。',
          'En aérien, le poids réel et le poids volumétrique sont à comparer. Le coefficient dépend du service.',
          'Air freight pricing may compare actual and volumetric weight. The conversion factor depends on the service.',
          'في الشحن الجوي تتم مراجعة الوزن الفعلي والحجمي حسب الخدمة، ويختلف معامل التحويل حسب طريقة الشحن.');
        need('count','size','weight');
      } else intro = volumeReply(text,say);
      break;
    case 'track':
      if (given.has('tracking')) {
        intro = say('谢谢，我按这个单号核对最新物流记录，再回复您。','Merci, je vais consulter le dernier suivi avec ce numéro et vous répondre.','Thanks. I’ll use that number to check the latest tracking update and get back to you.','شكراً، سأراجع آخر تحديث بهذا الرقم وأرد عليكم.');
      } else if (/没.{0,3}单号|单号.{0,2}(?:在哪|什么|多少|没有|找不到|丢了)|找不到.{0,3}单号|no tracking|without (?:a )?tracking|pas de num[eé]ro|sans num[eé]ro|ليس لدي|ما عندي/.test(text)) {
        need('product','shipped');
        end = verify;
      } else if (/怎么查|在哪查|如何查|自己查|查询入口|how (?:do|can|to)|comment|كيف/.test(text)) {
        trackingLink = true;
        intro = say('在巴森客户查单页验证手机号，再输入物流单号就能查看进度。验证码只在页面填写，请勿发给他人。','Sur la page de suivi Barsan, vérifiez votre numéro de téléphone puis saisissez le numéro de suivi. Gardez le code de vérification pour vous.','On the Barsan tracking page, verify your phone number and enter the tracking number. Please keep your verification code private.','على صفحة تتبع بارسان، تحققوا من رقم الهاتف ثم أدخلوا رقم التتبع. لا تشاركوا رمز التحقق مع أحد.');
      } else {
        need('tracking');
        end = say('我帮您核对最新物流记录。','Je vérifierai le dernier suivi.','I’ll check the latest tracking update.','سأراجع آخر تحديث للشحنة.');
      }
      break;
    case 'damage':
    case 'aftercare':
      intro = say('很抱歉给您添麻烦了。请先保留外包装和签收凭证。','Désolé pour ce désagrément. Merci de conserver l’emballage et le justificatif de réception.','I’m sorry for the inconvenience. Please keep the packaging and proof of delivery.','نعتذر عن الإزعاج. يرجى الاحتفاظ بالتغليف وإثبات الاستلام.');
      need('tracking',topic === 'damage' ? 'damagePhoto' : 'received');
      if (!missing.length) end = verify;
      break;
    case 'route':
      intro = say('中国到摩洛哥可以咨询海运拼箱、整柜和空运。','De la Chine au Maroc, nous pouvons étudier le groupage maritime, le conteneur complet ou le fret aérien.','For China to Morocco we can look at shared or full containers by sea, as well as air freight.','من الصين إلى المغرب يمكننا دراسة الشحن البحري بحاوية مشتركة أو كاملة، أو الشحن الجوي.');
      need('product','weight','size','arrival');
      break;
    default: return;
  }
  if (outside && ['route','quote','time','delivery','warehouse'].includes(topic)) {
    intro = say('这条线路的服务范围我需要先确认。','Je dois d’abord vérifier si nous desservons cet itinéraire.',
      'I’ll first check whether we cover this route.','سأتحقق أولاً من إمكانية خدمة هذا المسار.');
    end = enough = '';
    missing.length = 0;
    need('product','weight','size');
  }
  const list = new Intl.ListFormat(language,{ style:'long',type:'conjunction' }).format(missing.map(k=>fields[k][i]));
  let ask = !missing.length ? '' : alternate ? say('麻烦您补充一下' + list + '，好吗？','Merci de me préciser ' + list + '.','Please let me know ' + list + '.','يرجى تزويدي بالمعلومات التالية، ' + list + '.') :
    say('方便发一下' + list + '吗？','Pourriez-vous me préciser ' + list + ' ?','Could you share ' + list + '?','هل يمكنكم تزويدي بتفاصيل عن ' + list + '؟');
  if (i===0 && missing.length && !alternate) {
    const includes = key => missing.includes(key);
    const join = keys => new Intl.ListFormat('zh').format(keys.filter(includes).map(k => fields[k][0]));
    if (['quote','time','route'].includes(topic)) {
      const questions = [];
      if (includes('product')) questions.push('您要发什么货');
      if (includes('pickup') && includes('destination')) questions.push('从哪里发到哪个城市');
      else if (includes('pickup')) {
        const mention = text.match(/(?:^|[^\d.])([1-9]\d{0,3})\s*箱\s*(衣服|服装|鞋子|运动鞋|背包|玩具|陶瓷杯|耳机)/);
        const label = mention && (text.match(/\d+\s*箱/g) || []).length===1 ? '这' + mention[1] + '箱' + mention[2] : '';
        questions.push(label + '从哪个城市发货');
      }
      else if (includes('destination')) questions.push('送到哪个城市');
      if (includes('date')) questions.push('预计什么时候发货');
      if (includes('arrival')) questions.push('希望什么时候收到');
      const specs = join(['count','weight','size','sizeUnit','purpose','powered','packaging','protection']);
      ask = (questions.length ? questions.join('，') + '？' : '') + (specs ? '麻烦再发一下' + specs + '。' : '');
      if (topic==='quote' && includes('size') && includes('weight') && !includes('product') &&
          !includes('purpose') && !includes('powered') && !includes('protection') && !includes('packaging')) {
        ask = (questions.length ? questions.join('，') + '？' : '') + '麻烦发一下' +
          (includes('count') ? '箱数、' : '') + '总毛重和装箱后的总体积，没算体积的话给我每箱长宽高也可以。';
      }
      if (profile==='fashion' && !when && questions.length && specs && end.includes('品牌')) end = '';
    }
    if (topic==='battery') {
      const facts = join(['batteryType','capacity','batteries','photo','composition','packaging']);
      ask = (includes('installed') ? '电池是装在设备里，还是单独包装的？' : '') +
        (facts ? '麻烦发一下' + facts + '。' : '');
    }
    if (topic==='track' && !includes('tracking')) ask = '方便告诉我' + list + '吗？';
  }
  // 只调整已启用知识中缺少的追问项，不改变已给资料、结论、人工核实提示或计算结果。
  let personal;
  if (!outside && !alternate && missing.length && style?.topic===topic && style.language===language) {
    if (topic==='quote' && style.order.includes('photo') && !given.has('protection') && !missing.includes('protection')) need('photo');
    const personalized=personalAsk(style,language,missing);
    if (personalized) {
      ask=personalized;
      personal=style.revision;
      if (i===0 && style.greeting) intro=(style.greeting==='formal'?'您好，':'你好，')+intro;
    }
  }
  const parts = !missing.length && enough ? [enough] : [intro,ask,end];
  if (alternate && !ask) parts.unshift(say('您好，','Bonjour !','Hello!','مرحباً،'));
  const reply = parts.filter(Boolean).join(i === 0 ? '' : ' ');
  const reminder = outside ? '先核实线路范围' : manualTips[topic];
  const hint = used.map(row => ({ title:row.title, revision:row.revision, origin:library.get(originalKey(row)).origin }));
  return { advice:{ reply, sourceIds:used.map(r=>r.id), needsHuman:outside || !['route','volume','packing'].includes(topic) || price || when,
    reason:used.map(r=>r.title).join('、'), confidence:'medium', customerSummary:primary.title,
    extractedProducts:facts.product ? [facts.product] : [], followupSuggestion:reminder + '。' + primary.limits },
    trackingLink, guide:{ reminder, hint, missing:missing.map(k=>fields[k][0]), historyHit:facts.historyHit,
      ...(personal && {personal}) } };
}
