// 仅供员工按公司实际情况审核，模板不会自动写入正式知识库。
export const templates = [
  ['询价需要哪些资料', '从中国发货到摩洛哥，怎么询价？', '请发一下货物品名、照片、件数、总毛重、包装尺寸或总体积、提货城市和目的城市。如果有电池、液体或品牌标识，也请提前说明，方便同事核对运输方案。', '仅用于收集资料。价格和运输方案须经报价人员确认。', '海运询价', '询价，海运，报价，运费，多少钱，资料，发货，价格，报价单，prix，tarif，documents，devis，fret，quote，freight，shipping，cost，شحن，سعر，المعلومات，وثائق'],
  ['时效如何核实', '多久能到卡萨布兰卡？', '请告诉我预计备货时间、起运地和收货城市，我会请同事核对可用班次和预计时效。', '不承诺到货日期或固定运输时长。', '运输时效', '多久，时效，时间，几天，到货，交期，délai，livraison，transit time，delivery，مدة，موعد，الوقت'],
  ['含电产品的运输确认', '含电池的产品能发吗？', '麻烦提供产品照片和用途，并说明电池类型、容量、数量及是否装在设备内。有电池资料也请一并发来，方便同事核实。', '需人工审核，不能直接承诺可运输、清关或费用。', '特殊货物', '电池，带电，含电，锂电，batterie，battery，batteries，بطارية，بطاريات'],
  ['查询运输进度', '怎样查物流进度？', '如果已有巴森物流单号，可在客户查询页用手机号登录后输入单号查看进度。没有单号时，请提供货物名称和发货日期，便于核实。', '不要披露其他客户的订单、手机号或单号，进度仅以系统记录为准。', '订单查询', '物流单号，物流进度，查物流，跟踪，查货，运踪，查单，出库，tracking，suivi，تتبع，شحنتي'],
  ['货损反馈与售后', '签收发现破损怎么办？', '很抱歉给您带来不便。请先保留外包装和货物，并提供外箱、受损位置和签收凭证的照片，方便同事核查。', '转人工核查，不承诺责任、赔偿金额、退款或处理期限。', '售后', '破损，货损，赔偿，投诉，损坏，退款，remboursement，cassé，endommagé，dommage，damage，refund，broken，تلف，تعويض，استرداد'],
].map(([title,question,answer,limits,product,keywords]) => ({ title,question,answer,limits,product,keywords }));

// 只有问答和适用边界与内置原文完全一致时才提供参考译文。编辑过的公司问答保持原文。
const translations = [
  {
    fr: 'Pour préparer le devis, pourriez-vous nous envoyer le nom et une photo de la marchandise, le nombre de colis, le poids brut total, les dimensions des colis ou le volume total, ainsi que les villes d’enlèvement et de livraison ? Merci de préciser aussi s’il y a des batteries, des liquides ou des marques visibles.',
    en: 'To prepare a quote, please share the product name and photos, number of packages, total gross weight, package dimensions or total volume, and the pickup and delivery cities. Please also let us know about any batteries, liquids or visible brand marks.',
    ar: 'لإعداد عرض السعر، يرجى إرسال اسم البضاعة وصورها، وعدد الطرود، والوزن الإجمالي مع التغليف، وأبعاد الطرود أو الحجم الإجمالي، ومدينة الاستلام ومدينة التسليم. يرجى أيضًا توضيح ما إذا كانت الشحنة تحتوي على بطاريات أو سوائل أو تحمل علامات تجارية.',
  },
  {
    fr: 'Pouvez-vous préciser la date prévue de disponibilité de la marchandise, le lieu de départ et la ville de livraison ? Je vérifierai les départs possibles et le délai estimé avec mes collègues.',
    en: 'When do you expect the goods to be ready? Please share the pickup location and delivery city so I can check available departures and estimated transit times with the team.',
    ar: 'يرجى توضيح الموعد المتوقع لجاهزية البضاعة ومكان الشحن ومدينة التسليم، حتى أراجع مع زملائي مواعيد الانطلاق المتاحة والمدة التقديرية للنقل.',
  },
  {
    fr: 'Merci de nous envoyer une photo du produit et de préciser son usage, le type, la capacité et le nombre de batteries, et si elles sont installées dans l’appareil. Si vous avez une fiche technique des batteries, merci de la joindre pour vérification.',
    en: 'Please send a photo of the product, explain its use and confirm the battery type, capacity and quantity, and whether the batteries are installed in the device. Please include any available battery documentation for review.',
    ar: 'يرجى إرسال صورة للمنتج وتوضيح استخدامه ونوع البطاريات وسعتها وعددها وما إذا كانت مركبة داخل الجهاز. يرجى إرفاق أي مستندات متاحة عن البطاريات للمراجعة.',
  },
  {
    fr: 'Si vous avez un numéro de suivi Barsan, connectez-vous à la page de suivi avec votre numéro de téléphone et saisissez le numéro de suivi. Sinon, merci de préciser le nom de la marchandise et la date d’expédition pour que nous puissions vérifier.',
    en: 'If you have a Barsan tracking number, sign in to the tracking page with your phone number and enter the tracking number. Otherwise, please share the product name and shipping date so we can check.',
    ar: 'إذا كان لديك رقم تتبع من بارسان، يمكنك تسجيل الدخول إلى صفحة التتبع برقم الهاتف ثم إدخال رقم التتبع. إذا لم يكن لديك رقم تتبع، يرجى ذكر اسم البضاعة وتاريخ شحنها حتى نتمكن من التحقق.',
  },
  {
    fr: 'Nous sommes désolés pour ce désagrément. Merci de conserver la marchandise et son emballage et de nous envoyer des photos du carton, des parties endommagées et du justificatif de réception afin que nous puissions examiner la situation.',
    en: 'I’m sorry for the inconvenience. Please keep the goods and their packaging, and send photos of the outer carton, the damage and the proof of delivery so our team can review the issue.',
    ar: 'نأسف للإزعاج. يرجى الاحتفاظ بالبضاعة وعبوتها الخارجية وإرسال صور للكرتون من الخارج ومواضع التلف وإثبات الاستلام حتى يتمكن فريقنا من مراجعة الحالة.',
  },
];

export function referenceTranslation(row, language) {
  if (!['fr','en','ar'].includes(language)) return '';
  const index = templates.findIndex(t => ['question','answer','limits','title','product'].every(key=>t[key]===row[key]));
  return translations[index]?.[language] || '';
}
