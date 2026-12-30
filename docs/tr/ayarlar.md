# Ayarlar

[← README](../../README.tr.md)

Sahip web arayüzündeki `/settings` sayfasından ya da `cairn config` komutuyla beş isteğe bağlı özelliği açıp
kapatabilir. `.cairn/config.json` içinde yazılmayan özellik varsayılan olarak açık sayılır:

- **Değişiklik izi (`change-trail` / `changeTrail`)**: dış Markdown düzenlemelerini (kim, ne zaman, hangi dosya)
  kaydeder. Kapatılınca uzlaştırma durur; yeniden açılınca sahte dosya olayları yerine `.cairn/shadow` yeniden taban
  alır ve tek bir `external.gap` olayı yazılır. Kendi yazmaları ve `undo` geçmişi etkilenmez.
- **Ne değişti (`change-content` / `changeContent`)**: `changes --diff` ile farkları gösterebilmek için `.cairn/shadow`
  içinde önceki içerik kopyalarını saklar. Kapatılınca yalnız revizyonlar tutulur (`content_not_kept`).
  `change-trail` kapalıyken etkisizdir.
- **Canlı güncelleme (`live-updates` / `liveUpdates`)**: dosyalar değişince açık web sayfalarını `/api/events`
  üzerinden yeniler. Kapalıyken `/api/events` 404 döner ve sayfalar elle yenilenir; sunucu izleyicisi dizini ve
  açıksa değişiklik izini güncellemeyi sürdürür.
- **Bağlantısız anmalar (`mentions`)**: bağlantısız not anmalarını bulur ve bağlar. Kapalıyken `mentions`
  `feature_disabled` hatası verir, `help` komutu `(disabled)` gösterir ve `agent install` ajanın skill belgesinden
  çıkarır. Önceki bağlantılara dokunulmaz.
- **Güncellemeleri denetle (`update-check` / `updateCheck`)** yeni Cairnboard sürümünü npm üzerinden denetler.
  İstekleri engellemek için Güncellemeler bölümünden kapat ya da sunucuyu başlatmadan önce
  `cairn config set update-check off` komutunu çalıştır.

`/settings` sayfasında altı bölüm var: Genel (görünüm, dil ve ana sayfa projesi), Pano, Ajanlar, Wiki, Özellikler
(eklentiler ve değişiklik izi deposuyla birlikte) ve Güncellemeler. Bölümü dikey sekmelerden, dar ekranda
**Ayarlar bölümü** listesinden seç. `/settings#settings-board` gibi bağlantılar ilgili bölümü,
`/settings#settings-language` gibi bir satırın bağlantısı da o satırın bulunduğu bölümü açar.

Anahtarlar ve seçimler hemen kaydedilir. Bir metin ya da sayı alanında Kaydet düğmesi, değeri değiştirince çıkar; ok
tuşlarıyla ya da başka bir alanda kaydedilmemiş değişiklik varken yapılan seçimlerde de öyledir. Kaydedince onay
iletisiyle birlikte ilgili bölüm açılır. JavaScript kapalıyken bölümler alt alta kalır, bölüm bağlantıları çalışır ve
her formun Kaydet düğmesi görünür. Üst çubuktaki Ayarlar penceresi de aynı bölümleri sekmelerle gösterir; orada sekme
seçmek sayfanın adresini değiştirmez.

## Güncellemeler

Güncellemeler bölümü, Ayarlar sayfasında ve penceresinde çalışan Cairnboard sürümünü ve her kurulu ajan
yeteneğinin güncel mi eski mi olduğunu gösterir. Eski bir yeteneği **Yenile** düğmesiyle Cairnboard’u
yeniden başlatmadan tek başına güncelleyebilirsin. Mührü sağlamsa tek tıklama yeterli. Dosyayı düzenlediysen
veya mührü yoksa önce onayın istenir. Onayladığında mevcut dosya aynı klasöre `SKILL.md.bak-<zaman damgası>`
ya da `commands.md.bak-<zaman damgası>` adıyla yedeklenir, ardından
yeni yetenek kurulur. Birden çok yetenek eskiyse **Yeteneklerin hepsini yenile** düğmesi mührü sağlam olanları
hemen yeniler, düzenlediklerini tek onayda listeler; biri yenilenemezse öbürleri yine yenilenir. Ayarlar açıkken
dosya değiştiyse Ayarları yeniden yükle ve yeteneği tekrar gözden geçir.

Terminalde mührü sağlam yetenekler için `cairn post-update` komutunu, tek bir yetenekteki değişiklikleri
gözden geçirmek için `cairn agent install --target <target>` komutunu kullan.

Güncelleme denetimi açıksa sunucu, kayıtlı denetim yokken veya son denetimin üzerinden en az bir saat geçmişse,
açılışta arka planda `https://registry.npmjs.org/cairnboard/latest` adresine sorar. Kullanım sırasında günlük
denetim, kayıtlı denetimin üzerinden bir gün geçince yapılır.
Pano verilerini veya çerezleri göndermez. Denetim başarısız olursa hatayı yerel durum klasörüne yazar ve bilinen
son sürümü korur. Güncelle ve yeniden başlat düğmesi için başarılı bir denetim gerekir.
**Şimdi denetle** ile beklemeden tekrar sorgulayabilirsin. Kurmadan önce sürüm notlarını inceleyebilirsin.

Yeni sürüm varsa Ayarlar düğmesinde bir nokta, sol altta bir kart görürsün. Ayarlar düğmesi ve karttaki
**Güncelle** bağlantısı, kurulumu başlatabileceğin **Ayarlar → Güncellemeler** bölümünü açar. Kartı kapatırsan o
sürümün kartı bu tarayıcıda yeniden çıkmaz. Yeni sürüm olduğu sürece nokta görünür.

Sürüm notları varsa çalışan sürümün altındaki bölümde nelerin değiştiğini görebilirsin.
Sürüm atladıysan aradaki sürümlerin notları da burada görünür. Her sürüm, notlarının tamamına bağlantı verir.
**Güncellemeleri denetle** kapalıyken de bu notları görebilirsin.

`cairn start` ile başlattığında yeni sürüm varsa genel npm kurulumunda veya `main` dalındaki temiz bir git
deposunda güncelleyip yeniden başlatabilirsin. Düğme önce açık veri klasörünün anlık görüntüsünü `.cairn/backup`
altına `-before-update` son ekiyle kaydeder ve o klasörün en yeni üç otomatik yedeğini tutar. Yedek alınamazsa
sunucu çalışmaya devam eder, Ayarlar'da hatanın nedeni ve elle güncelleme komutları görünür. Yedeği çalışan sürüm
alır. İlk otomatik yedek, bu özelliği içeren bir sürümü kurduktan sonraki güncellemede alınır. O sürümü kurduktan
sonra `cairn start` komutunu bir kez durdurup yeniden çalıştır; o zamana kadar yedeğin adı Ayarlar'da çıkmaz, ama
`cairn backup list` ile görünür. Sembolik bağlantılar gibi yedeğe girmeyen dosyaların adı terminale yazılır.
Yeniden başlayınca sonuç ve yedeğin adı Ayarlar'da bir kez görünür. Yedeği bir kopyaya geri yüklemek için adını
`cairn restore` komutuna ver. Tarayıcı tekrar oturum açmanı isterse `cairn open` komutunu çalıştır.

Yeni sürüm varsa ve genel npm kurulumunu veya bağlı depoyu
elle güncelliyorsan sunucuyu durdur, listelenen kurulum komutlarını ve `cairn post-update` komutunu çalıştır,
ardından `cairn start` ile sunucuyu yeniden başlat. Cairnboard kurulum türünü belirleyemezse kurulumda
kullandığın araçla güncelle, ardından `cairn post-update` komutunu çalıştır.
npx ile son sürümü kullanmak için yeniden başlat.

## Eklentiler

Eklentiler varsayılan olarak kapalıdır. Ayarlar'daki **Pomodoro sayacı** anahtarı veri klasörünün
`.cairn/config.json` dosyasına `extensions.pomodoro` olarak yazılır. Anahtar değişikliği `fields` içinde
`extensions` ile bir `config.change` olayı bırakır; elle yapılan değişiklikler aynı denetimle `config.external`
olarak kaydedilir.

## Dil

`language` (`en` ya da `tr`) veri klasörünün arayüz dilidir; değer yoksa arayüz İngilizce açılır. Yalnız arayüzü
etkilemez: günlük bölüm etiketleri, Türkçe yazım kuralları ve wiki sıralaması da bu değeri izler. Pano sütun adları
sizin verinizdir, çevrilmez.

- **Web**: `/settings` sayfasındaki Genel bölümünden English ya da Türkçe seçin. Çalışan sunucu aynı süreçte
  dil değiştirir; sonraki sayfa (hata sayfaları dahil) yeni dildedir, yeniden başlatma gerekmez.
- **CLI**: `config get language` kodu yazar, `config set language tr|en` değiştirir; özelliklerle aynı yalnız-sahip
  kuralı geçerlidir (onay için `language` yazılır). `config --json` çıktısında `language` bulunur.
- CLI değişikliği ya da elle düzenleme sonrasında arayüz önceki dilde kalır. Yeni dili görmek için sunucuyu yeniden
  başlatın ya da `/settings` sayfasında dilin yanında çıkan Kaydet düğmesine basın.

## Pano

`/settings` sayfasındaki Pano bölümünde bir sütunun adını kaydedebilir, sütunu gizleyip gösterebilir veya bir basamak
yukarı ya da aşağı taşıyabilirsiniz. Her işlem ayrı kaydedilir. Sütun adı boş olamaz ve en çok 40 karakter olabilir.
Yalnız büyük-küçük harf ya da noktalı ve noktasız i farkıyla ayrılan adlar aynı sayılır. Her rolün ilk sütunu görünür
kalır. Sütun anahtarları ve rolleri değişmez.

Gizli sütunlar ve kartları arşivde görünür. Son gizli sütunu gösterdiğinizde arşiv panodan kalkar. Sütun sırası yeni,
sahiplenilen, bitirilen ve arşivden geri alınan kartların hedefini belirler. Şeritler rol sırasını korur. Sıra değişince
mevcut kartlar kendi sütunlarında kalır.

Sahiplenme süresi Ajanlar bölümündedir. Süreyi 5 ile 1440 arasında tam dakika olarak ayarlayabilirsiniz. Yeni süre
sonraki sahiplenmeler ve yenilemeler için geçerlidir. Sayfa açıkken ayarlar başka yerden değişirse Ayarlar'ı yeniden
açıp işlemi güncel değerlerle tekrarlayın.

Aynı ayarlara terminalden de ulaşabilirsiniz.

- `cairn config get columns` sütun anahtarlarını, adlarını, rollerini ve gizli olup olmadıklarını sırayla listeler.
- `cairn config set column.<key>.label "Yeni ad"` bir sütunun adını değiştirir.
- `cairn config set column.<key>.hidden on|off` bir sütunu gizler ya da gösterir.
- `cairn config set columns-order <key1>,<key2>,...` sütun sırasını belirler. Her anahtarı tam bir kez yazın.
- `cairn config get lease-minutes` süreyi okur, `cairn config set lease-minutes <minutes>` değiştirir.

## Ajan projesi

`agents.project`, kartları ve notları kodlama ajanlarına ait olan projeyi belirtir. Bir proje seçmek onun kartlarını
ve notlarını kendi panolarınızdan Ajanlar panosuna taşır; proje seçmemek orada kurulum adımlarını gösterir. İki seçim
de hiçbir kart dosyasını değiştirmez.

- **Web**: `/settings` sayfasındaki Ajanlar bölümünden bir proje ya da "Proje seçilmedi" seçin. Artık
  bir projeye karşılık gelmeyen kayıtlı kimlik, başka bir seçim yapılana ya da seçim kaldırılana kadar seçili bir
  "artık yok" seçeneği olarak görünür.
- **CLI**: `cairn config get agents-project` kimliği ya da `none` yazar; `cairn config set agents-project <id>|none`
  değiştirir. Kimlik var olan bir projenin tam kimliği olmalıdır; başlık ve takma ad kabul edilmez.

Biten ajan kartları belirli bir gün sayısından sonra kendiliğinden arşive taşınabilir:

- `agents.archiveAfterDays` 0 ile 365 arasında bir tam sayıdır; 0 (ya da değer olmaması) kapalı demektir.
  `cairn config set agents-archive-days <days>` ile ayarlanır, `cairn config get agents-archive-days` ile okunur.
  `/settings` sayfasında Ajanlar bölümünden de ayarlanabilir.
- `cairn agent archive`, ajan projesinin son güncellemesi bu gün sayısından eski olan bitmiş kartlarını arşiv (gizli)
  sütununa taşır. `--days <n>` tek bir çalıştırma için ayarın yerine geçer, `--dry-run` kartları taşımadan listeler,
  `--json` sonucu veri olarak yazar. Liste çıkarıldıktan sonra değişen bir kart çalışmayı durdurur; taşınmış kartlar
  taşınmış kalır.
- Aynı arşiv kayıtlı ayarla kendiliğinden de çalışır: sunucu başlarken, sunucu açıkken saatte bir ve
  `cairn card done`, `cairn card move` ya da `cairn card update --column` ajan projesinin bir kartını bitti sütununa
  koyduğunda. Sunucu bu taşımaları `system:archive` aktörüyle kaydeder. Eşzamanlı yazma, eksik arşiv sütunu ya da ajan
  projesi gibi her sorun o çalışmayı sessizce bitirir, sonraki çalışma yeniden dener; onu tetikleyen komut bu yüzden
  hiçbir zaman hata vermez. Sunucu yalnız beklenmeyen hataları günlüğe yazar.

Yapılıyor sütununda takılan kartlar `cairn context` çıktısının `stale_cards` bölümünde listelenir:

- `agents.staleAfterDays` 0 ile 365 arasında bir tam sayıdır; değer yoksa 7'dir, 0 bölümü kapatır.
  `cairn config set agents-stale-days <days>` ile ayarlanır (7 kayıtlı değeri siler), `cairn config get
  agents-stale-days` ile okunur ya da `/settings` sayfasında Ajanlar bölümünden değiştirilir.

## Dersler

`lessons.mode` değeri `off` (varsayılan, kaydedilmez) ya da `shadow` olur. Gölge kipte `card claim` ve
`cairn context`, bir ajana sunacakları notlardaki dersleri `.cairn/lessons/usage.jsonl` dosyasına yazar ve
çıktılarında hiçbir şeyi değiştirmez; `lesson list` neyin seçildiğini ve sonradan yeniden yazılıp yazılmadığını
gösterir. Bkz. [CLI](cli.md).

- **CLI**: `cairn config get lessons-mode` kipi yazar; `cairn config set lessons-mode off|shadow` onu özelliklerle
  aynı yalnız-sahip kuralıyla değiştirir. Henüz web denetimi yoktur.

## Ana sayfa projesi

`home.featuredProject`, ana sayfada ilk sırada, diğerleriyle aynı genişlikte bir kutuda gösterilen projedir.
"Otomatik" (değer yok) seçiliyken ana sayfa en çok açık kartı olan etkin projeyi öne çıkarır.
Ajan projesi öne çıkarılamaz.

- **Web**: `/settings` sayfasındaki Genel bölümünden bir proje ya da "Otomatik" seçin. Ana
  sayfanın hangi projeleri listelediği ana sayfanın kendisinden seçilir.
- **CLI**: `cairn config get featured-project` kimliği ya da `none` yazar; `cairn config set featured-project
  <id>|none` aynı tam kimlik kuralıyla değiştirir.

## Wiki denetimleri

Wiki bölümü, `wiki lint` ve `wiki check` komutlarının `.cairn/config.json` dosyasından okuduğu wiki
ayarlarını toplar:

- `lint.staleDays`, bir sayfanın `updated` tarihi bu kadar günden eskiyse `wiki lint` komutunun onu `stale` olarak
  bildirdiği gün sayısıdır. 0 ile 3650 arasında bir tam sayıdır; değer yoksa 180'dir, 0 bildirimi kapatır. 180
  kaydetmek kayıtlı değeri siler. Diğer `lint` anahtarlarına dokunulmaz.
- `rules`, `wiki check` ve ajan yazımlarının uyguladığı yazım kurallarının ciddiyetini tutar: `required`, `sources`,
  `links` ve `filename`. `error` (yazım reddedilir), `warn`, `off` ya da kayıtlı değeri silen Varsayılan seçilebilir.
  Zorunlu alanlar, kaynaklar ve bağlantılar varsayılan olarak uyarır. `filename` varsayılan olarak kapalıdır;
  `tr-wiki` şemasında varsayılanı `info` olur, `wiki check` bunu kapalı sayar ve `cairn config get wiki-rules` `info`
  olarak yazar.
- `lint.secret_text`, kimlik bilgisine benzeyen metinler için varsayılan olarak `warn` düzeyinde uyarı verir.
  Ayarı `/settings` sayfasındaki Wiki bölümünden veya `.cairn/config.json` dosyasından değiştirin.
  [Gizli bilgi](wiki.md#gizli-bilgi) bölümüne bakın.
- **Web**: `/settings` sayfasındaki Wiki bölümünden gün sayısını ya da bir kuralın ciddiyetini
  değiştirin. Her kayıt yapılandırma sürümünü denetler; başka yerden önce yapılmış bir değişiklik ezilmez, çakışma
  olarak reddedilir.
- **CLI**: `cairn config get wiki-stale-days` gün sayısını yazar, `cairn config set wiki-stale-days <days>`
  değiştirir. `cairn config get wiki-rules` her kuralı ciddiyetiyle listeler; kayıtlı değer yoksa satır `default` ile
  işaretlenir. `cairn config set wiki-rule.<rule> error|warn|off|default` tek bir kuralı değiştirir.

`.cairn/config.json` dosyasını elle düzenlemek çalışmaya devam eder; sayfa ve CLI dosyada ne varsa onu gösterir. Elle
yazılmış 3650'den büyük bir `lint.staleDays` yine okunur, ancak sayfa ve CLI en çok 3650 kaydeder.

## Belge kaynakları

`.cairn/config.json` içinde `documents.vaults` (Obsidian kasa adı → yerel klasör) ve `documents.repos` (`owner/repo` →
yerel klon klasörü) tanımlayabilirsin; örneğin `"Atlas"` kasasını `"../atlas"` klasörüne, `"acme-labs/orbit"` deposunu
`"../orbit"` klasörüne bağlayabilirsin. Göreli bir klasör yolu veri klasörüne göre çözülür; böylece makineler arasında
eşzamanlanan bir veri klasöründe her makinede aynı kardeş yolları kullanabilirsin. Toplamda en çok 50 kaynak
ekleyebilirsin.

Web arayüzü bu klasörlerden yalnız salt okunur olarak Markdown dosyaları okur ve bu klasörlere hiç yazmaz;
yapılandırılan kaynakların proje sayfalarında nasıl göründüğü için [Web arayüzü](web-arayuzu.md) belgesine
bakabilirsin.

- `cairn config get documents` her kaynak için `kind<TAB>name<TAB>folder` biçiminde bir satır (önce kasalar, sonra
  depolar) ya da kayıtlı kaynak yoksa `none` yazar. Yapılandırılmış çıktı için `--json` kullanabilirsin
  (`cairn config --json` çıktısında da `documents` bulunur).
- `cairn config set documents.vault.<name> <folder>|none` bir kasa klasörü ekler, günceller ya da `none` ile kaldırır
  (örneğin `cairn config set documents.vault.Atlas ../atlas`).
- `cairn config set documents.repo.<owner/repo> <folder>|none` bir yerel depo klonunu ekler, günceller ya da `none` ile
  kaldırır (örneğin `cairn config set documents.repo.acme-labs/orbit ../orbit`).
- İki `config set` komutu da diğer `config set` komutları gibi sahibin etkileşimli terminalini ve ayar adının yazılarak
  onaylanmasını ister; `--dry-run` seçeneğini destekler.

## Görünüm

Genel bölümünün ilk satırları, sunucuya hiç gönderilmeyen ve tarayıcı başına saklanan seçimlerdir: Mod (Sisteme uy,
Açık ya da Koyu), Cam efekti, Arka plan hareketi ve Tarayıcı bildirimleri (bkz. [Web arayüzü](web-arayuzu.md); açmak
tarayıcıdan izin ister, izin verilmezse kapalı kalır ve nedenini yazar). Mod ile üst çubuktaki açık/koyu düğmesi
birbirini izler; "Sisteme uy" seçilince sayfa yeniden işletim sisteminin açık ya da koyu tercihini izler. **İpuçlarını
göster** varsayılan olarak açıktır. Zil panelindeki ipuçlarını bu tarayıcıda gizlemek için bu seçeneği kapatın. Bu
satırlar JavaScript ister, JavaScript yoksa gizli kalır.

## Komutlar

Ayarları herhangi bir terminalden okuyabilir, kendi etkileşimli terminalinizden ya da `/settings` sayfasından
değiştirebilir ve iz revizyonlarını koruyarak saklanan içerik kopyalarını temizleyebilirsiniz:

```sh
node dist/cairn.mjs config --data "./cairn-data" --json
node dist/cairn.mjs config get change-trail --data "./cairn-data"
node dist/cairn.mjs config set change-content off --data "./cairn-data"
node dist/cairn.mjs config get language --data "./cairn-data"
node dist/cairn.mjs config set language tr --data "./cairn-data"
node dist/cairn.mjs config clear-shadow --data "./cairn-data"
```

`config set` ve `config clear-shadow` ile yazmak için sahibin kendi etkileşimli terminali ve yazılı onayı gerekir.
TTY olmayan akışlarda veya bilinen bir kodlama ajanı kabuğunda `owner_only` hatası verilir. `config set` için ayarın
adını (örneğin `language` ya da `lease-minutes`), `config clear-shadow` için `clear` yazın. `--actor` verilmezse `owner`
(`cli:owner`) kullanılır. `cairn context`, ajanı etkileyen kapalı özellikleri `settings` bölümünde listeler.

## Kim neyi yapabilir

Bazı işlemler yalnız size aittir: ayarları değiştirmek, proje silmek, başka bir aktörün süresi dolmamış
sahiplenmesini devralmak (`--steal`), depo bağlamak, yetenek ve kanca kurmak, var olan verinin üzerine yedek yüklemek.

- Bunlar oturum açtığınız web arayüzünde ya da kendi terminalinizde, onayı yazmanızdan sonra çalışır. Ajanlar için
  olan komutlar bu işlemleri hiç yapmaz.
- Claude Code, Codex, Gemini CLI, Cursor ve Antigravity CLI kabuklarında çalışmayı reddederler.
- Ajan, henüz ayarı olmayan bir klasörü kurabilir (`init --detect --yes`), kayıtlı ayarları bu yolla değiştiremez.
- Aktör adı (`--actor`, `CAIRN_ACTOR`) çağıranın yazdığı addır. Değişiklik izi onu kaydeder; kart sahiplenmesi ve
  `undo` da insanlar ve ajanlar birbirinin işini yanlışlıkla bozmasın diye bu ada bakar. Yazanın kim olduğunu
  kanıtlamaz: `--actor owner` yazan bir ajan sizin sahiplendiğiniz kartı bırakabilir ya da son komutunuzu geri
  alabilir. Her ajana kendi adını verin.

Bu koruma yanlışlıklara karşıdır, onu aşmaya çalışan bir programa karşı değildir. Ajan sizin kullanıcı hesabınızla
çalışır: kendi terminalini sürebilir, bu değişkenleri silebilir ya da `.cairn/config.json` ile Markdown dosyalarını
doğrudan düzenleyebilir. `cairn changes`, Cairnboard dışındaki düzenlemeler dahil kaydedilen değişiklikleri listeler.
Güvenmediğiniz bir ajanın bilgisayarınızda komut çalıştırmasına izin vermeyin.

## Ayar olayları

- Dil, pano, ajan projesi, öne çıkan ana sayfa projesi, arşiv gün sayısı, takılı gün sayısı ve wiki denetimleri
  ayarlarını web veya CLI üzerinden, belge kaynaklarını CLI üzerinden, ana sayfadaki proje görünürlüğünü web üzerinden
  değiştirmek `config.change` olayı yazar. Olayın `fields` dizisi yalnız değişen alan adlarını taşır. Özellik açma ve
  kapatma işlemleri de `config.change` yazar ve `feature`, `before`, `after` alanlarını kullanır. `config.language` ve
  `config.home` olay adları artık kullanılmaz.
- `features`, `language`, `home.hiddenProjects`, `home.featuredProject`, `agents.project`, `agents.archiveAfterDays`,
  `agents.staleAfterDays`, `lint.staleDays`, `rules`, `documents`, `leaseMinutes`, `lessons.mode` ve sütun adı,
  görünürlüğü veya sırasındaki elle düzenlemeler algılandığında `owner:external` aktörüyle `config.external` yazılır.
  Özellik değişiklikleri `changed` ve `after`, diğer izlenen ayarlar `fields` ile kaydedilir. Sütun alanları
  `columns.label`, `columns.hidden` ve `columns.order` adlarını kullanır. Elle sütun eklemek ya da silmek kaydedilen
  sütun sırasını değiştirir. Sürüm değişmiş ve önceki alan özetleri bulunamıyorsa `unknown: true` listelenen
  alanların değişmiş olabileceğini belirtir.
- Gölge deposunu temizlemek `shadow.clear` olayı yazar.
