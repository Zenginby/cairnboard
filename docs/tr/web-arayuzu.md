# Web arayüzü

[← README](../../README.tr.md)

Arayüz, veri klasörünün `language` değerini kullanır (`en` ya da `tr`, `init --language` ile seçilir); değer yoksa
İngilizce açılır. Dili `/settings` sayfasındaki Genel bölümünden değiştirin: çalışan sunucu hemen geçer. CLI ile ya da
elle değiştirdikten sonra sunucuyu yeniden başlatın ya da `/settings` sayfasında dilin yanındaki Kaydet düğmesine basın
([Ayarlar](ayarlar.md)).

`npm start` web arayüzünü derler, sunucuyu başlatır ve tarayıcıyı açar. Sunucu 4321–4340 aralığındaki
ilk boş portu kullanır ve yalnızca geri döngüde (`127.0.0.1` ve `::1`) dinler. Çalışan arayüzü yeniden açmak için
`cairn open` kullanın.

Arayüz `http://<26 harf>.cairnboard.localhost:4321/` gibi size özel bir adreste açılır. Harfler anahtarınızdan
türetilir: bu makinede hep aynıdır, başkası tahmin edemez; `*.localhost` her zaman kendi makinenizi gösterir. Başka
adresler (`127.0.0.1`, `localhost`) reddedilir. Tarayıcılar çerezi bir adın bütün portlarında paylaştığı için sabit
bir ad, aynı makinedeki başka bir hesabın başka porttaki bir sayfayla çerezi toplamasına izin verirdi.

Okumalar dahil her sayfa oturum çerezi ister. `npm start` ve `cairn open` tarayıcıyı 60 saniye geçerli, tek
kullanımlık bir bağlantıyla açar; çerez sonra 30 gün geçerlidir ve sunucu yeniden başlasa da kalır. Çerezi
olmayan tarayıcı `cairn open` çalıştırmanızı isteyen bir sayfa görür. Anahtar veri klasöründe değil, kullanıcının
durum klasöründe tutulur. Burada sahip olmanızı sağlayan bu oturumdur; ajanların yazdığı aktör adları bunu
kanıtlamaz (bkz. [Kim neyi yapabilir](ayarlar.md#kim-neyi-yapabilir)).

Oturum çereziyle korunan okuma API’si `/api/home`, `/api/board`, `/api/notifications`, `/api/away?since=<ISO>`,
`/api/cards/:id` ve
`/api/notes/:id` yollarında
yalnız GET sunar (HEAD de desteklenir).

**Ana sayfa.** Tarih ve toplam kart sayılarının ardından Senden beklenenler gelir. Öncelik sırasına göre en fazla
üç istek kısa birer satırda görünür. Sorunun tamamını ve kart ayrıntılarını yerinde okumak için bir isteğe bas.
Sıradaki istekler satırına basınca en fazla dört istek daha görünür. Hepsi bağlantısı Senden beklenenler sayfasını
açar. Önerilen cevabı seçince kart, gönderilmeye hazır bir taslakla açılır. Senden beklenenler sayfasında doğrudan
cevap verebilirsin. Cevaplar kart yorumlarına eklenir ve ajan kartı güncelleyip hâlâ senden bir şey bekleyene kadar
soruyla birlikte Cevapladıkların bölümünde görünür. Bekleyen istek yoksa ana sayfa en son güncellenen süren kartı
ayrıca gösterir; o kartın adı bir proje kutusunda zaten geçiyorsa göstermez.

Ana sayfa ve Projeler, biten kartların yüzdesini ve işler tamamlandıkça dolan on taşlık bir sırayı gösterir.
Kutularda kart sayıları ve kaç isteğin seni beklediği yazar. Ana sayfada ayrıca süren ya da sıradaki iş,
günlükteki son iş veya proje açıklaması görünür. Hangi projelerin görüneceğini "Ana sayfada" düğmesinden seçebilirsin.
Hem süren hem bitmiş kartı olan projelerin taşlarında bir dalga gezer. Dalgayı durdurmak için `/settings`
sayfasındaki Genel bölümünde Arka plan hareketi'ni kapat ya da sisteminde hareket azaltmayı aç.

Projelerin altında en fazla altı ajan işi, son yorumu ve ne kadar sürdüğüyle görünür; sahiplenme süresi dolan iş
de belli olur. Günlük, geniş ekranda projelerin yanında, dar ekranda ajan işlerinin altında yer alır. Beş haftalık
takvim, her gün kaç iş kaydedildiğini rengin dört tonuyla gösterir. Bugünün etrafında bir halka vardır. Ayrıntılar için
imleci günün üzerinde tut ya da klavyeyle kaydı olan bir güne odaklan. Kaydı olan bir güne basınca o gün açılır.
Takvimin altında kaydı olan son iki günün en fazla altışar işi görünür. Ardından araştırmalar ve son notlar gelir.
Geniş ekranda sağdaki Sabitlenenler paneli açıkken ve aynı notları gösterirken Sabitlenenler kutusu gizlenir;
paneli kapatınca kutu geri gelir.

**Günlük.** Gün sayfası, gün penceresi ve ay önizlemesi işleri, projelerin ilk göründüğü sırayla gruplar.
Her projede işler dosyadaki sırayla eskiden yeniye dizilir ve projesiz işler en sonda yer alır. Yeni işlerin
yazıldığı saat 24 saat biçiminde gösterilir. Proje sayfasındaki iş listesi tam tarihi ve saati gösterir.
Saatler sunucunun yerel saat dilimine göre gösterilir. Eski işlerde saat bilgisi boş kalır.

**Sen yokken.** 30 dakika etkinlik olmayınca ana sayfa değişiklik izinden biten ve başarısız ajan işlerini,
taşınan kartları ve yeni kararları tarih altındaki bir satırda özetler. Ayrıntıları görmek için satırı açabilir,
kapalıyken bile Gördüm düğmesiyle bir sonraki gelişine kadar gizleyebilirsin. Bir şey değişmediyse otomatik özet
gizli kalır. İlk gelişinde son 24 saati göstermesini isteyebilirsin. Özet yüklenemezse yeniden deneyebilir,
değişiklik izi kapalıysa satırdaki bağlantıyla Ayarlar'ı açabilirsin.

**Akıcı kaydırma ve sayfa geçişleri.** Cam temasında cam kutular (paneller, pano sütunları, başlıklar, belge
sayfaları) her kutu için canlı arka plan bulanıklığı istemek yerine, camın rengi ile pencereye sabitlenmiş, önceden
bulanıklaştırılmış `cam-<mod>-frost.png` sahne kopyası üst üste çizilerek gösterilir; canlı bulanıklık yazılımla
çizim yapan bir tarayıcıyı (GPU rasterı olmayan bir Linux makinesi) saniyede yaklaşık 20 kareye düşürüyordu. Görünüm
aynıdır; yalnız üst çubuk, pencereler ve küçük yüzen öğeler canlı bulanıklığı korur. İmleci bir bağlantının üstünde
tutmak sayfayı önceden yükler, böylece sekme açmak hızlıdır: sayfalar `/speculation-rules.json` dosyasını gösteren bir
`Speculation-Rules` başlığıyla döner (aynı kaynak ve oturum çerezi; `/api`, `/auth`, `/board?columns=` ile indiren,
başka yerde açılan, `rel="nofollow"` ya da `data-no-prefetch` taşıyan bağlantılar hiçbir zaman önceden yüklenmez).
Yeni sayfa, üst çubuk yerinde dururken eskisinin üzerinde 150 ms içinde belirir (belgeler arası görünüm geçişi);
hareket azaltma açıkken sayfalar anında değişir. Bu özellikleri bilmeyen tarayıcılar sayfayı eskisi
gibi yükler.

**Ajan panosu.** Ajan işlerini bir projede toplayın ve `.cairn/config.json` dosyasına
`"agents": { "project": "<proje-kimliği>" }` olarak yazın. Bu projenin kartları ana panodan çıkar,
`/agents` sayfasında (aramanın yanındaki robot düğmesi) görünür. Ana sayfa süren işler sütunlarından en fazla altı
işi, boş olmayan diğer görünür sütunlardan ise iş sayılarını gösterir.
`"hidden": true` taşıyan sütun (örneğin `{ "key": "archive", "label": "Arşiv", "role": "done", "hidden": true }`) iki
panoda da görünmez: incelenen ajan kartlarını oraya taşıyın, panonun Arşiv bağlantısından açın. CLI ve API bütün
sütunları ve kartları listelemeyi sürdürür.
Sahiplenme süresi dolduğunda (sahiplenme kontrolündeki gibi 5 dakikalık saat payıyla) iki panoda da ajanın
adından sonra "süresi doldu" yazar. Bitiş zamanı araç ipucunda görünür. Kart sayfası kartı artık herkesin
alabileceğini söyler ve ajanın adını kaldıran Bırak düğmesini sunar (`POST /cards/<id>/release`).

**Kart konuları.** İlk konuyu eklemek için projeyi düzenle ve Konular bölümünü aç. Bir konunun adını
değiştirdiğinde kartları aynı konuda kalır. Konuyu kaldırmak için adını sil. Önce açık kartlarını bitir ya da
konularını değiştir.

Proje sayfasındaki Konular kutusu her konuda kaç kartın açık olduğunu ve kaçının sürdüğünü gösterir. Bir satırı
seçerek panoyu o konuya göre süzebilirsin. Panodaki konu düğmeleriyle başka bir konuya geçebilir ya da projenin
tüm kartlarını görebilirsin. Kart eklerken seçtiğin konu hazır gelir. Yeni bir kartta ya da kartı düzenlerken
önce projeyi, sonra bir konuyu ya da Konusuz seçeneğini seç. Projeyi değiştirirsen eski konu kaldırılır.

**Kart penceresi.** Pano bir kartı pencerede açar. Kapat'ın yanındaki Geniş görünüm, uzun Markdown için pencereyi
içerik genişliğinin tamamına açar; bu tarayıcı seçimi hatırlar. Geniş bir tablo kendi içinde yana kayar. Dar ekranda iki
genişlik aynı olduğundan düğme gizlenir.

**Senden.** Araç çubuğundaki ya da sütun başlığındaki Senden süzgeci cevabını bekleyen kartları gösterir.
Önerilen bir cevabı seçince kart açılır ve cevap kutusu dolar. Göndermek için Cevabı gönder düğmesine bas.

**Araçlar (isteğe bağlı).** Cairnboard makinenizi taramaz. Kendi tarayıcınız her makine için bir görüntüyü
`.cairn/tools/<makine>.json` dosyasına yazabilir; en az biri varsa Araçlar sekmesi her aracı türü, hangi makinelerde
olduğu, kullanım sayısı ve açıklamasıyla listeler. Biçim, sürüm 1:
`{ "version": 1, "machine": "dizustu", "scannedAt": "2026-11-14T09:00:00Z", "tools": [{ "name": "fener",
"kind": "skill", "description": "…", "cost": "…", "link": "https://…", "uses": { "count": 3, "last": "2026-11-13" } }]
}`. Araç başına
yalnız `name` zorunludur; bağlantı `https://`, `http://` ya da `obsidian://` ile başlamalıdır. 1 MB'tan büyük, başka
sürümde ya da bozuk dosya uyarıyla atlanır. Görüntüler kayıt değildir: değişiklik izi, arama ve yedek dışındadır.

**Bildirimler.** Ajan panosu düğmesinin yanındaki zil sizi bekleyenleri listeler: ajan projesi ayarlıysa `review`
sütunundaki ya da bir bitti sütununda işi biten ajan kartları, ayrıca bitti ve gizli sütunlar dışında `failed` ya da
`waiting` (cevabınızı bekliyor) etiketi taşıyan her kart. Hem başarısız hem bekleyen bir kart bir kez, başarısız
olarak görünür. Zildeki sayı bu tarayıcının henüz göstermediği öğeleri sayar. Panelde kartlar, güncellemeler ve
uyarılar için birer sekme vardır; her sekme kendi sayısını gösterir ve panel, yeni öğesi olan ilk sekmede açılır.
Bir sekmeyi göstermek onun öğelerini okundu sayar, öbür sekmeler saymayı sürdürür. Listeden çıkıp geri dönen kart
yeniden sayılır. Liste canlı güncelleme kanalını izler, sayfa açıkken değişir; sunucu bildirim durumu tutmaz.
Ayarlar → Genel → Tarayıcı bildirimleri açıkken Cairnboard bir sekmede açık olduğu sürece yeni kart ve güncellemeler
için sistem bildirimi gelir. Gizli sekme dakikada bir sorar, kapalı sekmeye bildirim gelmez. Kartı `cairn card
update <ref> --tag failed` ya da `--tag waiting` ile işaretleyin. `--tag` listenin tamamını yazar, bu yüzden kartın
diğer etiketlerini de verin. Ajanlara bunu ne zaman yapacaklarını projenin `AGENTS.md` dosyasında söyleyin.
**Okunanları temizle** ile açık sekmenin okunan öğelerini listeden çıkıp geri dönene kadar bu tarayıcıda
gizleyebilirsiniz.

**Uyarılar.** Bu sekme, üstlenme süresi dolan kartlara, güncelleme bekleyen sürüyor kartlarına ve hâlâ üstlenilmiş
bitmiş kartlara bağlantı verir. Uyarılar zilin sayısına eklenir, okunduktan sonra temizlenebilir ve yalnızca panelde
görünür.

**İpuçları.** En az beş kartı olan bir panoda uyarı yoksa, Kartlar sekmesinin altında kullanılmayan bir özellik için
bir ipucu görünebilir. **Kapat**, o ipucunu bu tarayıcıda gizler. Başka bir ipucu sonraki bir gün görünebilir.
İpuçları yalnızca panelde görünür ve zildeki sayıyı değiştirmez. Ayarlar → Genel → **İpuçlarını göster** seçeneğini
kapatabilirsiniz.

**Güncellemeler.** Zil yeni Cairnboard sürümlerini kartlardan ayrı gösterir. Sürümü seçerek
[Ayarlar → Güncellemeler](ayarlar.md#güncellemeler) bölümünü açabilir, yeniden denetleyebilir, sürüm
notlarını okuyabilir veya güncellemeyi kurabilirsin. Güncellemeden sonraki 14 gün boyunca, sürüm notları varsa
zil kurulu sürümde nelerin değiştiğini de gösterir. Notları Ayarlar'da açmak için **Yenilikler**'i seç. Bu notlar
güncelleme denetimi kapalıyken de görünür. Sunucu yeniden başlarken sekmeyi açık tut.
Bağlantı kurulamazsa `cairn open` komutunu çalıştır.

**Pomodoro sayacı.** Varsayılan olarak kapalıdır; Ayarlar → Özellikler'den açılır. Açıkken Hızlı not düğmesinin
üstünde (yan tutulan telefonda yanında) bir sayaç düğmesi durur: sayaç kurulu değilken saati, kuruluyken aşamayı ve
kalan süreyi gösterir. Tıklayınca açılan panel sayfayı kilitlemez; buradan süreleri (25/5, 50/10 ya da özel) seçer,
Yapılacak ya da Sürüyor sütunundan bir kart bağlar, aşama bitince karta yorum, ses ya da masaüstü bildirimi
seçersin. Küçült ya da Esc paneli kapatır. Mola kendiliğinden başlamaz. Sayaç tarayıcıda tutulur: sayfa yenilense
ya da sekme değişse de sürer, bütün sekmeler aynı sayacı gösterir. Bütün Cairnboard sekmeleri kapalıyken hiçbir şey
çalışmaz; bu arada biten aşama bir sekme açılınca gösterilir ve yorumu bir kez yazılır.

**Yalnız manzara.** Açık/koyu görünüm düğmesinin yanındaki dağ düğmesi, hareketli arka plan dışındaki her şeyi
gizler. Dönmek için Esc'ye basın, ekrana tıklayın ya da **Geri dön**'ü seçin. Sayfa yeniden yüklenmez; yazdığınız
metin ve kaldığınız yer korunur. Pomodoro sayfasında sayaç başlayınca bu görünüm kendiliğinden açılır ve ekranda
yalnız küçük sayaç kalır; sayaç ayarlarındaki **Sayaç çalışırken yalnız sayacı göster** seçeneğiyle kapatabilirsiniz.
360 pikselden dar telefon ekranında düğmeye yer yoktur.

**Hızlı notlar ve sabitlenenler şeridi.** Herhangi bir sayfada (bir yazı alanında ya da başka bir pencerede değilken)
`N` tuşuna basarak ya da yüzen Hızlı not düğmesine tıklayarak hızlı not penceresini açabilir, isteğe bağlı bir projeye
bağlayıp sabitleyerek (`Notu sabitle`) Markdown not (`kind: note`) ekleyebilir ya da betiksiz `/notes/new` sayfasını
kullanabilirsiniz. Pencereden kaydettiğinizde bulunduğunuz sayfada kalırsınız ve kaydedilen notun bağlantısı görünür;
`/notes` sayfasında da Not ekle bağlantısı bulunur. Not sayfalarında betiksiz Sabitle / Sabitlemeyi kaldır düğmesi
(`POST /notes/<ref>/pin`) yer alır; 90 rem ve daha geniş ekranlarda her sayfada (tarayıcıda `localStorage` içinde
saklanan, varsayılan olarak açık) katlanabilir bir sabitlenen notlar şeridi, satırdan sabitlemeyi geri almayla kaldırma
ve canlı güncelleme desteği sunulur.

**Not düzenleme.** Not sayfasındaki Düzenle eylemi betiksiz `/notes/<ref>/edit` formunu açar: başlık, Markdown gövde ve
proje. Kaydetmek, formun açıldığı sürümle `POST /notes/<ref>` gönderir. Not bu arada başka yerde değiştiyse form
metniniz korunarak geri gelir (409); `error` düzeyindeki bir yazma kuralı da formu kuralın adıyla döndürür (422), `warn`
düzeyindeki bir kural kaydı engellemez ve not sayfasında tek bir uyarı satırı gösterir. Genel bakış sayfası, kimliği
bozuk notlar ve ajan projesinin notlarında Düzenle eylemi yoktur; bunlar dosyalarında düzenlenir.

**Proje özeti.** Yeni proje formunun Açıklama alanında veri klasörünün diline göre “Amaç ve kapsam” ve “Güncel
kararlar” başlıkları hazır gelir. Kaydetmeden önce bu başlıkları doldurabilir, değiştirebilir veya silebilirsin. Bağlı
bir depoda çalışan ajanlar bu özeti işin başında alır. İşleri kartlarda, adımlarını kabul maddelerinde tut. Güncel
kararları özete yaz ve karar değişikliklerini günlüğe kaydet. Mevcut proje metinleri olduğu gibi kalır. Proje
sayfasında boş başlıklar gösterilmez. Özetin görünür içeriği yalnızca boş başlıklardan ve belge bağlantılarının
listesinden oluşuyorsa **Özet ekle** ile düzenleme formunu açabilirsin. Eksik başlangıç başlıkları mevcut metne
eklenir. Değişiklikler ancak formu kaydettiğinde yazılır.

**Proje sayfası ve belgeler.** Proje sayfası bir belge sitesinin kapağı gibi çalışır: solda belge ağacı, yanında proje
özeti, açık kartlar, işler ve notlar yer alır. Proje gövdesinde yapılandırılmış bir belge kaynağına
([Ayarlar](ayarlar.md)) giden bağlantılar ağaç öğesine dönüşür: `obsidian://open?vault=…&file=…` (örneğin
`obsidian://open?vault=Atlas&file=Overview`), GitHub `blob/…/*.md` (tek dosya) ve GitHub `tree/…` (bir klasör: içindeki
Markdown dosyaları `README.md` başta olacak biçimde, alt klasörler grup olarak listelenir; gizli klasörler ve
`node_modules` atlanır, en çok 4 derinlik ve 300 dosya taranır). Yalnız bu tür bağlantılardan oluşan bir satır
açıklamada yinelenmez; diğer bağlantılar Bağlantılar panelinde kalır. Arama (⌘K ve `/search`) projeleri ve
ağaçtaki dosyaları da kapsar; dosya dizini yarım dakikada tazelenir. Sorgudaki her kelime bir kelimenin başıyla
eşleşir (`cairnboar` `Cairnboard`'u bulur; tek harf yalnız tam kelimeyle eşleşir), `cairn search` de böyledir.
Ajanlar aynı ağacı
`cairn project docs <proje>`, tek bir belgeyi `cairn project doc <proje> <yol|bağlantı>` ile okur ([CLI](cli.md)).

Bir belge aynı çerçevede `/projects/<id>/docs/<source>/<path>` adresinde açılır; sağda "Bu sayfada" içindekiler
tablosu (h2 ve h3 başlıkları), Obsidian çağrı kutuları (callouts), kasa içinde çözülen `[[wikilinks]]`, belge sayfası
olarak açılan göreli bağlantılar ve dosyayı Obsidian'da ya da GitHub'da açabileceğin bir düğme bulunur. Belge
kaynakları yalnız salt okunur açılır. Bir kaynak bu makinede yoksa ya da bağlı dosya bulunamıyorsa öğe ağaçta
kullanılamıyor olarak görünür ve özgün bağlantısını korur.

Belgede en az iki konu ve karta taşınanlar dahil en az sekiz iş varsa konular tek tek açılır. Açık iş sayılarına
bakarak bir konu seçebilir ya da **Tümü** ile belgenin tamamını görebilirsin. **Kapalıları göster** ile kapalı ve
iptal edilmiş işleri görebilirsin. `/` tuşuyla **İş bul** alanına geçip kapalı işler dahil tüm konularda kod, başlık
ya da metin arayabilirsin. Enter tuşu, kodunu tam yazdığın işi ya da tek eşleşen işi açar. Kodlu bir işi açınca
bağlantısını adres çubuğundan kopyalayabilirsin (örneğin `#job-orb-3`).

Eski bir dış planın bir konusunda işe başlandığında her açık iş için projeye bağlı bir kart aç. Projede konular
varsa kartın konusunu da seç. Taşınan her işin onay kutusu yerine kart kimliğini yaz. Örneğin
`- c-xxxxxx · ORB-10 · …`. Belge bu işi taşınmış olarak sayar, böylece açık iş yalnızca panoda bir kez sayılır.
Taşıma için ayrı bir komut yoktur. Belge kaynakları salt okunur kalır. Ajanlar kartları açıp değiştirilecek
satırları sahibine verir. Planı ancak sahibi bu düzenlemeyi isterse değiştirirler.
