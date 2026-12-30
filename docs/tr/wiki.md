# Wiki

[← README](../../README.tr.md)

Pano ya da wiki işine `context` ile başlayın; sayfa özetleri ve bağlantı sayılarını `wiki index` ile okuyun:

```sh
node dist/cairn.mjs context --data "./cairn-data" --budget 1200 --json
node dist/cairn.mjs wiki index --data "./cairn-data" --json
node dist/cairn.mjs wiki index --format markdown --data "./cairn-data"
node dist/cairn.mjs changes --since 0 --actor owner:external --diff --limit 20 --data "./cairn-data" --json
```

`changes` kaydedilen yazmaları listeler; `--since <sıra|ISO>`, `--target <kimlik|yol>` ya da `--actor <ad>` ile
süzün. `--diff` olay başına en çok 200 satır ve 16 KiB gösterir. Varsayılan sınır 20, en yüksek sınır 200 olaydır.
Dışarıdan yapılan düzenlemeler, sunucu izlerken beş sessiz saniyeden sonra ya da CLI yazmalarından, `changes` ve
`context` komutlarından önce kaydedilir. Sıradan okuma komutları ve `--dry-run` bunu yapmaz. İlk tarama başlangıç
durumunu sessizce kaydeder. Salt okunur ya da kilitli veri klasöründe `reconcile_skipped` döner, okumalar sürer.

`context --actor <ad>`, o aktörün son bağlam okumasından beri olan `owner_changes` kayıtlarını verir; aktör
verilmezse son 24 saati gösterir. Çıkış 4 ile dönen revision çakışmasında `changes --target <ref> --diff`
çalıştırın, notu yeniden okuyun ve güncel revision ile yeniden deneyin. Çakışma son kayıtlı aktörü ve zamanı bildirir.

`note list` varsayılan olarak hızlı notları listeler; wiki sayfalarını katmak için `--all`, tür seçmek
için `--kind concept` ekleyin. `note show` giden bağlantıları ve geri bağlantıları da verir. Bağlam
paketinde uyanış, etkin projeler, kartlar, yakın tarihli kararlar, merkez sayfalar ve bekleyen iş
sayıları bulunur; `--project <ref>` kapsamı daraltır. `stale_cards` bölümü, yapılıyor rolündeki bir sütunda olup
claim süresi dolmuş (lease artı beş dakika) ya da `agents.staleAfterDays` gündür (varsayılan 7, 0 kapatır)
güncellenmemiş kartları nedeniyle listeler; örneğin `claim ended (agy)` ya da `not updated for 17 days`.

Mevcut Türkçe Obsidian kasasını başlatmadan ve dosyalarını değiştirmeden okuyabilirsiniz:

```sh
node dist/cairn.mjs context --data "./existing-vault" --preset tr-wiki --json
node dist/cairn.mjs wiki lint --data "./existing-vault" --preset tr-wiki --json
```

`tr-wiki`, Türkçe klasörleri ve `tur`, `etiketler`, `guncelleme` gibi alanları kanonik JSON anahtarlarına
eşler. Ham kaynakları ve yardımcı dosyaları wiki sayfalarına katmaz. Geçici okuma kipinde türetilen
dizin işletim sisteminin durum klasöründe durur; kasada `.cairn` oluşmaz. Yazma için başlatılmış veri
klasörü gerekir. Yeni bir Türkçe wiki oluşturmak için [CLI](cli.md) belgesindeki çağrıyla
`init "./new-wiki" --preset tr-wiki --language tr --actor owner` çalıştırın.

Yeni klasörlerde `tr-wiki` projenin konularını `konular`, kartın konusunu `konu` alanında saklar. Mevcut Türkçe
klasörlerde klasör sahibi `init --detect` çalıştırana kadar `topics` ve `topic` alanları kullanılır.

Önce yakala, sonra derle. Başlatılmış veri klasöründe UTF-8 `.md` ya da `.txt` kaynağını içe aktarın:

```sh
node dist/cairn.mjs ingest --title 'acme source' --file source.md --url https://example.com/source --actor agent --data "./cairn-data" --json
node dist/cairn.mjs ingest --title 'acme source' --body - --actor agent --data "./cairn-data" --dry-run --json
node dist/cairn.mjs search 'acme' --type raw --data "./cairn-data" --json
```

`--body -` stdin okur; kaynak metnini bir pipe ya da ajanın stdin arayüzüyle verin. Girdi en fazla
5 MB olabilir; ikili ya da geçersiz UTF-8 girdi reddedilir. `--url` yalnız kaynak adresini kaydeder,
içerik indirmez. Ingest, kaynak/tarih künyesinin arkasına özgün girdi baytlarını saklar ve aynı işlemde
işlenmemiş araştırma kaydı oluşturur. Aynı girdi baytları yeniden verilirse yeni dosya açmadan
`duplicate: true` döner. Dönen araştırma kaydına kısa özet yazın, yalnız doğrudan etkilenen sayfaları
güncelleyin; ayrıntılı sentezi ihtiyaç doğana bırakın. Ham kaynakları değiştirmeyin; düzeltmeleri ve
tarihli güncellemeleri wiki sayfasına yazın. İddiaları kaynağa dayandırın, çelişkileri `> [!WARNING]`
ile koruyun; değişen bilgide önceki değeri tarihli üstü çizili metinle ya da `valid_from` / `valid_until`
ve `superseded_by` alanlarıyla saklayın.

`note add` ve `note update`, birlikte kullanılamayan `--pin` ve `--unpin` seçeneklerini destekler.
Not ve araştırma ekleme/güncelleme komutları geçerlilik ve yerine geçen kayıt için
`--valid-from YYYY-MM-DD`, `--valid-until YYYY-MM-DD` ve `--superseded-by <ref>` kabul eder.
`research add` ve `research update` ayrıca isteğe bağlı,
serbest, tek satırlık ve en çok 100 karakterlik `--category '<metin>'` seçeneğini kabul eder (güncellemede
boş değer alanı siler; tr-wiki düzeni bunu `kategori` olarak saklar).

Özet ve doğrudan etkilenen sayfalar kaydedilince `research show <research-id>` ile araştırmanın güncel
revision değerini okuyup işlenmiş olarak işaretleyin. Yer tutucular yerine kaydın kimliğini (ya da yol
seçicisini) ve revision değerini yazın; özet güncellemesi ingest sonucundaki revision değerini değiştirir.

```sh
node dist/cairn.mjs research update <research-id> --processed --if-revision <revision> \
  --actor agent --data "./cairn-data" --json
```

Eksik kalan kaynakları işlenmemiş bırakın. Bu adım tamamlanan kaynağı lint'in `unprocessed_source`
bulgularından ve bağlam paketinin bekleyen sayısından çıkarır; ayrıntılı sentez yine sonraya kalabilir.

Sayfayı kaydetmeden önce tam taslağını stdin üzerinden, veri klasörüne göre hedef yoluyla denetleyin:

```sh
node dist/cairn.mjs wiki check - --path wiki/concepts/acme.md --data "./cairn-data" --json
node dist/cairn.mjs wiki lint --verify --evidence --code --data "./cairn-data" --json
```

`wiki check` taslağı kaydetmez; hata varsa çıkış 5 döner. `required`, `sources`, `links`, `filename`
kuralları `config.rules` ciddiyetlerini kullanır; zorunlu alanlar, kaynaklar ve bağlantılar varsayılan
olarak uyarıdır. Bunlar ve `lint.staleDays` ile gelen `stale` yaşı `/settings` sayfasındaki Wiki
bölümünden ya da `cairn config set` ile değiştirilir. `wiki lint` dosyaları onarmadan raporlar; `--strict` hata ya
da uyarıda çıkış 5 döndürür.
`--verify` ham kaynak özetlerini yeniden hesaplar, `--evidence` alıntı ve sayıları yerel ham metinle
karşılaştırır, `--code` bağlanmış projede referans verilen kodun değişmesini denetler. Kanıt denetimi
bir iddianın doğru olduğunu kanıtlamaz. Bulguları inceleyip düzeltmeleri onayladıktan sonra ajana
uygulatın. Günlükte sıradan `--item` yerine `--decision`, `--discovery`, `--pitfall`, `--lesson` ile
karar, keşif, tuzak ve ders kaydedebilirsiniz.

### Gizli bilgi

`secret_text`, kartlarda, notlarda, araştırma kayıtlarında, projelerde ve günlük dosyalarında kimlik bilgisine
benzeyen metinleri bildirir. Üst bilgiler de denetlenir. Denetim dizindeki düzenlenebilir sayfaları kapsar.
Ham kaynaklar kapsam dışındadır. Dizin boyut sınırına uyan dosyalarda her satırın ilk 16.384 karakteri denetlenir.

Konumu ve gizli bilgi türünü görmek için `cairn wiki lint --only secret_text` çalıştırın.
`cairn wiki check - --path <yol>` taslağı da denetler. `cairn context` bulgu sayısını verir ve özetlerinde bu metni
gizler. Uyarı, şüpheli metni hiçbir zaman göstermez. Denetimi kapatmak için **Ayarlar → Wiki → Gizli bilgi**
seçeneğini kullanın veya `.cairn/config.json` dosyasında `lint.secret_text` değerini `off` yapın.

Metni kaldırın ve anahtarı aldığınız hizmetten yenileyin. Değişiklik izindeki önceki kopyaları silmek için
Ayarlar'da **Depoyu temizle** düğmesini kullanın.
[Bilinen güvenlik sınırlamalarına](../../SECURITY.md#known-limitations) bakın.

Keşif, tuzak ya da ders `→ [[not]]` ile bir nota bağlandığında işlenmiş sayılır. Lint'in `unprocessed_lesson`
bulgusu son 30 günün işlenmemiş kayıtlarını tek tek gösterir; daha eskiler kaybolmaz, en eski kayıtta tek bir
bulguda (hedef `older`) sayılarıyla birlikte toplanır. Bağlam paketindeki `unprocessed_lessons` hepsini sayar,
`unprocessed_lessons_older` bunların kaçının eski olduğunu gösterir. Birikmiş kayıtları topluca işlemek için hepsini
`journal list --unprocessed --json` ile listeleyin:

```sh
node dist/cairn.mjs journal list --unprocessed --data "./cairn-data" --json
```

`lesson list` aynı kayıtları kanıtlarıyla (gün, bölüm, proje, bağlı notlar) gösterir; her notun kaç kez ve en son ne
zaman bağlandığını yazar ve aynı dersin yeniden yazılmış gibi görünen kayıtlarını gruplar; bkz. [CLI](cli.md).

Bir notta yeri olan ders, satırını bir blok kimliğiyle bitirir; örneğin
`Sayfalamadan önce bir dağıtımı en fazla iki kez yeniden dene. ^d-retry-budget`. Aynı dersle yeniden karşılaşan sonraki
bir kayıt onu yeniden yazmak yerine `→ [[deploy-lessons#^d-retry-budget]]` ile ona bağlanır; bu bağlantı kaydı da
işlenmiş sayar. Böyle bir dersi bulmak için `lesson match "<metin>"` çalıştırın.

`mentions`, bir notun adını (başlık, dosya adı ya da takma ad; Türkçe büyük/küçük harf katlamasıyla)
geçirip ona bağlantı vermeyen sayfaları listeler; kod, var olan wiki bağlantıları ve nota zaten bağlantı
veren sayfalar atlanır. Kesme işaretinden sonraki ek anma sayılır (`Acme'de`), bitişik ek sayılmaz.
`--link <yol>:<satır>` o satırdaki tek anmayı onayınızdan sonra wiki bağlantısına çevirir; `undo` geri alır.

```sh
node dist/cairn.mjs mentions @notes/acme --data "./cairn-data" --json
node dist/cairn.mjs mentions @notes/acme --link notes/board.md:12 --actor owner --data "./cairn-data"
```

İsteğe bağlı Claude Code Write/Edit ve SessionStart kancalarını kendiniz bir terminalden kurabilirsiniz:

```sh
node dist/cairn.mjs agent install --target claude --hooks --dry-run --json
node dist/cairn.mjs agent install --target claude --hooks
node dist/cairn.mjs agent check --json
node dist/cairn.mjs doctor --data "./cairn-data" --json
```

Kurulum ayar farkını gösterir, onay ister, başka kancaları korur ve mevcut ayarları atomik olarak
değiştirmeden önce yedekler. `CLAUDE_CONFIG_DIR` varsa `~/.claude` yerine onu kullanır. Kanca normal
veri keşfini (`CAIRN_DATA` ya da kayıtlı varsayılan) kullanır; başlatılmamış kasa için çağrıda açıkça
`--data` ve `--preset` gerekir. Önerilen sayfa metnini ayarlı kurallarla denetler; hataları engeller,
uyarıları ajanın bağlamına verir. Veri bulunamazsa, düzenleme belirsizse ya da beklenmedik girdi
gelirse izin verir; bu yüzden taslak denetimini de kullanın. Kapsam Claude Code Write/Edit'tir;
kabukla yazma ve diğer ajanlar kapsam dışındadır. Ayrıntı: [Claude Code kanca protokolü](https://code.claude.com/docs/en/hooks).

Claude Code ve Codex, `startup`, `clear` ve `compact` olaylarında `cairn context --hook session-start` çalıştırır.
Codex için `cairn agent install --target agents --hooks session` çalıştırın. Kurulum `~/.codex/hooks.json` dosyasını
kullanır. `CODEX_HOME` için mutlak bir yol verdiyseniz `$CODEX_HOME/hooks.json` dosyasını kullanır. Codex klasörü
yoksa kancayı atlar. Kurulumdan veya değişiklikten sonra Codex'te kancayı `/hooks` ile inceleyip onaylayın.

Antigravity CLI için `cairn agent install --target antigravity-cli --hooks session` çalıştırın. CLI ve uygulama
`~/.gemini/config/hooks.json` dosyasını paylaşır. `cairnboard` kaydı SessionStart olayında
`cairn context --hook antigravity-session-start` çalıştırır. Üç ajan da aynı bağlamı ve uyarıları alır.
Oturum kancaları salt okunur ve aktörsüz çalışır, imleçleri güncellemez. `my_cards` için
`cairn context --actor <ad>` çalıştırın.

Yalnızca Claude Code wiki yazma kancası için `--hooks write` kullanın. Kurulum elle eklenen veya özelleştirilen
oturum komutlarını korur. `agent check`, `claude-session-hook`, `codex-session-hook` ve `antigravity-session-hook`
kancalarını listeler. `doctor` içindeki `session_hook` denetimi eski veya elle eklenmiş komutları bildirir.
Oturum kancaları isteğe bağlıdır.
