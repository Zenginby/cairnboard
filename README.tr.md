<img src="docs/images/logo.png" alt="Cairnboard logosu: üst üste dizili piksel taşlar" width="96">

# Cairnboard

**Kodlama ajanlarınızın da kullanabildiği yerel proje panosu, wiki ve günlük.**

[Hızlı başlangıç](#hızlı-başlangıç) · [Karşılaştırma](#benzer-araçlarla-karşılaştırma) ·
[Belgeler](#belgeler) · [English](README.md)

[![CI](https://github.com/Zenginby/cairnboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Zenginby/cairnboard/actions/workflows/ci.yml)
[![Lisans: MIT](https://img.shields.io/badge/lisans-MIT-blue.svg)](LICENSE)
![Node.js ≥ 22.23.4](https://img.shields.io/badge/node-%E2%89%A5%2022.23.4-green.svg)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img src="docs/images/board-light.png"
    alt="Cairnboard panosu: iki projeden kartlarla Backlog, Doing ve Done sütunları">
</picture>

Cairnboard, kodlama ajanlarıyla (Claude Code, Codex, Gemini CLI, Cursor) çalışan geliştiriciler için yerel bir
proje panosu, not ve günlük uygulamasıdır. Birden çok projeyi, Obsidian'da da açılabilen düz Markdown
dosyalarından oluşan tek bir klasörde tutar; ajanınıza bir komut satırı aracı verir, ajan bir kartı alır,
ilerlemesini yazar ve yaptığını günlüğe kaydeder. Ajanınız kendi terminalinde çalışır ve
panoyu ortak durum olarak kullanır.

**Durum:** erken sürüm (0.13.0), geliştirme sürüyor. Pano, wiki, günlük, web arayüzü ve komut satırı aracı
çalışıyor; dosya biçimleri değişebilir. Arayüz, veri klasörünün diline göre Türkçe ya da İngilizce açılır
(`init --language tr|en`). Görseller İngilizce örnek veriyle çekildi.

## Neden Cairnboard

Cairnboard, sizin ve ajanlarınızın ortak durumu ve hafızasıdır: ne planlandı, kim üzerinde çalışıyor, neye neden
karar verildi. Bugün ajan başlatmaz.

- **Birçok proje tek yerde.** Bütün depolarınız için tek pano, wiki ve günlük; ayrıca ayrı bir ajan panosu.
- **Kalıcı hafıza.** Her projenin wiki'si, notlar, saklanan kaynaklar, kararlar ve dersler. `cairn context`, oturum
  başında ajana güncel durumu verir.
- **Birlikte çalışmaya uygun.** Ajan bir kartı belirli bir süre için üzerine alır; okuduğu sürümü belirterek
  yazdığında kart o arada değiştiyse yazma reddedilir. Böylece ajanlar ve siz birbirinizin yazdığını ezmezsiniz. Çıktı,
  sabit çıkış kodları olan sürümlü bir `--json` biçimidir.
- **Düz dosyalar.** Kartlar, notlar ve günlük günleri ön bilgili (frontmatter) Markdown dosyalarıdır. Her
  düzenleyicide ya da Obsidian'da açılır, Git ya da `cairn backup` ile yedeklenir
  ([CLI](docs/tr/cli.md#yedekleme-ve-geri-yükleme)).
- **Yalnız yerel.** Sunucu yalnız bu bilgisayardan erişilir, her sayfa oturum çerezi ister; verileriniz
  bilgisayarınızda kalır ([güvenlik modeli](#güvenlik-modeli)).

### Benzer araçlarla karşılaştırma

Bilgiler her projenin kendi belgelerinden, Aralık 2026. Eskiyen bir satır görürseniz issue açın.

| | Veri nerede | Ajan nasıl bağlanır | Arayüz | Kapsam |
| --- | --- | --- | --- | --- |
| **Cairnboard** | Bütün projeler için tek Markdown klasörü | `--json` çıktılı komut satırı, yetenek (skill) ile öğretilir | Web, komut satırı | Projeler arası pano, wiki ve günlük |
| [Backlog.md](https://github.com/MrLesk/Backlog.md) | [Depodaki Markdown dosyaları](https://github.com/MrLesk/Backlog.md#2-initialize) ya da Git'siz bir klasör | [`--json` çıktılı komut satırı](https://github.com/MrLesk/Backlog.md#cli--json) | [Web, terminal, komut satırı](https://github.com/MrLesk/Backlog.md#one-project-three-ways-to-work) | Bir deponun ya da [çok depolu çalışma alanının](https://github.com/MrLesk/Backlog.md#multi-repo-workspaces) görevleri, belgeleri ve kararları |
| [Beads](https://github.com/gastownhall/beads) | [`.beads/` içinde Dolt veritabanı](https://github.com/gastownhall/beads/blob/main/docs/architecture/dolt.md) | JSON çıktılı komut satırı ya da [MCP sunucusu](https://github.com/gastownhall/beads/blob/main/docs/integrations/mcp-server.md) | Komut satırı; [topluluk arayüzleri](https://github.com/gastownhall/beads/blob/main/docs/community-tools.md) | İş bağımlılık grafiği, [süreli üstlenme](https://github.com/gastownhall/beads/blob/main/docs/multi-agent/coordination.md) ve proje hafızası |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | [Yerel uygulama verisi](https://www.vibekanban.com/docs/troubleshooting); işler [kendi kurduğunuz sunucuda](https://www.vibekanban.com/docs/self-hosting/overview) | Ajanları kendisi başlatır; ayrıca [MCP sunucusu](https://www.vibekanban.com/docs/integrations/vibe-kanban-mcp-server) | Web | Ajanları çalışma alanlarında çalıştırır, değişikliklerini inceletir. Şirket kapandı; projeyi [topluluk sürdürüyor](https://www.vibekanban.com/blog/shutdown) |
| [Task Master](https://github.com/eyaltoledano/claude-task-master) | Projedeki [`tasks.json`](https://github.com/eyaltoledano/claude-task-master/blob/main/docs/task-structure.md) | [MCP sunucusu ya da komut satırı](https://github.com/eyaltoledano/claude-task-master#quick-start) | Komut satırı, [VS Code eklentisi](https://github.com/eyaltoledano/claude-task-master/blob/main/apps/extension/README.md) | Gereksinim belgesini görevlere böler; [`loop` komutu](https://github.com/eyaltoledano/claude-task-master/blob/main/apps/docs/capabilities/loop.mdx) Claude Code'u çalıştırır |

Başka bir araç size daha uygun olabilir: görevler kodla aynı depoda durup birlikte birleşsin istiyorsanız Backlog.md,
ajanlar büyük bir bağımlılık grafiği üzerinde çalışıyorsa Beads, ajanları tek uygulamadan çalıştırıp değişikliklerini
incelemek istiyorsanız Vibe Kanban, işe bir gereksinim belgesiyle başlıyorsanız Task Master.

### Neden MCP sunucusu yok

Cairnboard'da şimdilik MCP sunucusu yok. Bu bir eksik değil, bilinçli bir karar:

- **Hedeflediği ajanlar komut çalıştırabiliyor.** Claude Code, Codex, Gemini CLI ve Cursor `cairn` komutunu doğrudan
  kullanır; sunucu aynı işleri ikinci bir yoldan sunmuş olurdu.
- **Herkes için tek sözleşme.** Ajanlar, betikler ve siz aynı komutları, aynı sürümlü `--json` zarfını ve yazarken
  aynı revizyon denetimini kullanırsınız.
- **İzlemesi kolay.** Her adım, ajanın terminalinde okuyup kendiniz de çalıştırabileceğiniz bir komuttur.

MCP sunucusu, sohbet uygulamaları gibi komut çalıştıramayan uygulamalarda işe yarar. Buna ihtiyacınız varsa hangi
uygulamadan neyi okumak istediğinizi yazarak [issue açın](https://github.com/Zenginby/cairnboard/issues).

## Nasıl çalışır

<img src="docs/images/demo.gif"
  alt="Demo: ajanınızdan önce bir proje, sonra bir özellik istersiniz; ajan projeyi ve kartı açar, kartı üstlenir,
  çalıştıkça ölçütlerini işaretler, bitirir ve işi günlüğe kaydeder; alttaki sayfalar canlı güncellenir">

```mermaid
flowchart LR
    you["Siz<br/>web arayüzü"]
    data[("Markdown klasörü<br/>kartlar · notlar · günlük")]
    agent["Ajanınız, terminalinde<br/><code>cairn card claim · done</code><br/><code>cairn journal add</code>"]
    you -->|planlar| data
    data -.->|canlı| you
    agent -->|çalışır| data
```

## Hızlı başlangıç

Node.js ≥ 22.23.4 gerekir.

Yalnızca denemek için `npx cairnboard` çalıştırın. Günlük kullanım için terminalinizde şu komutları çalıştırın.

```sh
npm i -g cairnboard
cairn setup
cairnboard
```

`cairn setup` yapılacakları gösterir ve bir kez onay ister. Varsayılan veri klasörü `~/Cairn` olur.
`cairnboard` yerel sunucuyu başlatır ve tarayıcınızı tek kullanımlık bir giriş bağlantısıyla açar.

Çalışan arayüzü `cairn open` ile yeniden açın. Veri klasörünü seçmek için `cairn start --data <yol>` kullanın.
Var olan bir Obsidian kasanız mı var? `cairn init --detect "./kasa" --dry-run --actor owner` komutuyla
klasör eşlemelerini önizleyin. Bkz. [CLI](docs/tr/cli.md).

## Ajanınızla kullanın

`cairn setup` algıladığı ajanlara yeteneği kurar ve Claude Code için oturum başında pano özetini açar.
Hedefleri veya kancaları kendiniz seçmek için `cairn agent install` kullanın.

```sh
cairn agent install
```

`--target` verilmezse yetenek Claude Code'a (`~/.claude/skills`) ve `~/.agents/skills` klasörünü okuyan ajanlara
(Codex, Gemini CLI, Cursor, Antigravity masaüstü) kurulur. Ajana göre:

- **Claude Code:** yetenek. Wiki sayfalarını kayıt öncesinde denetlemek ve oturum başında `cairn context` pano özetini
  (açık kartlar, süresi dolmuş claim'ler ve pano sağlığı) yüklemek için `--target claude --hooks` ekleyin. Tek kanca
  seçmek için `--hooks write` veya `--hooks session` kullanın. [Kanca ayrıntıları](docs/tr/wiki.md)
- **Codex, Gemini CLI ve diğerleri:** yetenek. `cairn agent print`, bir projenin `AGENTS.md` dosyasına
  yapıştıracağınız kısa bir parça basar; o projede çalışan ajanlar panoyu böylece bilir.
- **Antigravity CLI:** ilk kez `cairn agent install --target antigravity-cli`; sonraki düz kurulumlar onu da günceller.

Her yazma bir aktör adıyla kaydedilir. Ajanlar `--actor agent` verir; kendi terminalinizde başka bir ad vermediğiniz
sürece aktör `owner` olur:

```sh
cairn card add --title "Sonraki adım"
```

Yetenek ajana iş akışını öğretir (komut satırı aracını tam yoluyla çağırır):

```sh
cairn card list --unassigned --column-role todo --compact --json
cairn card claim <kart> --actor agent --json
cairn card check <kart> 1 --actor agent --json
cairn card done <kart> --if-revision <sürüm> --actor agent --json
cairn journal add --label acme --title "Yaptığım iş" --item "…" --actor agent --json
```

Sonraya kalan iş, önceliğine göre yapılacaklar sütununa girer; ajan onu mevcut bir kartın yanına koyar:

```sh
cairn card add --title "Sonraki adım" --column backlog --after <kart> --actor agent --json
```

`.cairn/config.json` içinde bir projeyi `"agents": { "project": "<proje-id>" }` olarak adlandırırsanız kartları
ayrı bir ajan panosuna taşınır; ajan işi sizinkinden ayrı durur.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.png">
  <img src="docs/images/agents-light.png"
    alt="Ajan panosu: bekleyen, ajanın aldığı (2 ölçütten 1'i bitti) ve tamamlanmış kartlar">
</picture>

## Güncelleme

Cairnboard, son denetim yoksa veya üzerinden en az bir saat geçtiyse açılışta npm'de yeni sürüm arar.
Kullanım sırasında da günde bir kez denetler. Bu denetimleri Ayarlar'dan kapatabilirsiniz.
Yeni sürüm varsa Ayarlar düğmesinde bir nokta ve sol altta bir kart görünür. **Ayarlar → Güncellemeler** nelerin
değiştiğini gösterir. `cairn start` ile çalışan genel npm kurulumu ya da `main` üzerindeki temiz
bir kopya tek düğmeyle güncellenir: Cairnboard veri klasörünüzün bir yedeğini alır, sürümü kurar ve yeniden başlar.

Genel npm kurulumunu terminalden güncellemek için sunucuyu durdurup şunları çalıştırın:

```sh
npm i -g cairnboard
cairn post-update
cairn start
```

Depo kopyası için gereken komutları **Ayarlar → Güncellemeler** listeler. Ajanlarınızın kullandığı yetenek bir kopyadır,
kendiliğinden değişmez: `cairn post-update` onu yeniler, sizin düzenlediğiniz yeteneklere dokunmaz. **Ayarlar →
Güncellemeler** de yetenekleri yeniler; düzenlenmiş olanı değiştirmeden önce sorar ve yedeğini saklar. `cairn doctor`
veri klasörünü ve ajan kurulumunu denetler, `cairn doctor --board` panodaki kart sorunlarını bildirir. Ayrıntı:
[Ayarlar](docs/tr/ayarlar.md#güncellemeler).

## Neler var

Çekirdek, ajanlarınızla ortak kullandığınız pano, wiki ve günlüktür:

- **Pano ve kartlar:** öncelik, kabul ölçütleri, Şimdi / Sonra / Senden satırları, yorumlar ve ölçütler için kanıt.
- **Proje wiki'si:** her projenin kendi wiki'si olabilir; depoda ya da Obsidian kasasında zaten tuttuğunuz
  Markdown dosyalarından oluşur. Sayfalar Cairnboard içinde açılır: sayfa ağacı, içindekiler, uyarı kutuları ve
  wikilink'ler çalışır. Salt okunurdur; ajanlar aynı sayfaları `cairn project docs` ile okur
  ([klasör bağlama](docs/tr/ayarlar.md#belge-kaynakları)).
- **Notlar:** ayrı sayfası olan kısa notlar. Projeye ya da birbirine bağlanır, sık bakılanlar sabitlenir.
- **Araştırma:** saklanan kaynaklar ve bulgular; eskiyen sayfaları ve kırık bağlantıları bulan denetimlerle
  ([Wiki komutları](docs/tr/wiki.md)).
- **Günlük:** günün işleri; kararlar, bulgular, tuzaklar ve derslerle.
- **Arama:** ⌘K / Ctrl+K kartları, notları, araştırmaları, projeleri ve proje wiki'si sayfalarını bulur.
- **Bildirimler:** biten ya da incelemenizi bekleyen ajan kartları ile `waiting` ya da `failed` etiketli bütün kartlar.
- **Yedek:** `cairn backup` ve `cairn restore` ([CLI](docs/tr/cli.md#yedekleme-ve-geri-yükleme)).

### İsteğe bağlı araçlar

Yan araçlar siz isteyene kadar görünmez. Yeni veri klasörü onlar kapalı başlar; birini kapatmak kartlarınızı ve
notlarınızı değiştirmez.

- **Pomodoro:** küçük bir sayaç ya da bugünün planını da tutan tam bir çalışma alanı. İkisi de
  **Ayarlar → Özellikler → Eklentiler** altından açılır
  ([Pomodoro çalışma alanı](docs/pomodoro-workspace.md), İngilizce).
- **Araç listesi:** makinelerinizdeki araçların sayfası. Yalnız kendi tarayıcınız bir döküm yazdığında görünür
  ([Web arayüzü](docs/tr/web-arayuzu.md)).

| | |
| --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/home-dark.png"><img src="docs/images/home-light.png" alt="Ana sayfa: çalışma alanı özeti, günlük takvimi, proje ilerlemesi ve sabitlenen notlar"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/card-dark.png"><img src="docs/images/card-light.png" alt="Pencerede açılmış bir kart: Şimdi ve Sonra satırları, kabul ölçütleri"></picture> |
| Ana sayfa | Kart |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/project-dark.png"><img src="docs/images/project-light.png" alt="Proje sayfası: solda wiki, yanında açık kartlar ve notlar"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/project-wiki-dark.png"><img src="docs/images/project-wiki-light.png" alt="Proje wiki'sinden bir sayfa: tablo, uyarı kutusu, sayfa içi başlıklar ve Obsidian'da aç düğmesi"></picture> |
| Proje | Proje wiki'si |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/note-dark.png"><img src="docs/images/note-light.png" alt="Tablosu ve başka bir nota bağlantısı olan, sabitlenmiş bir not"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/journal-dark.png"><img src="docs/images/journal-light.png" alt="İki işin, bir kararın ve bir bulgunun yazılı olduğu günlük günü"></picture> |
| Not | Günlük |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/search-dark.png"><img src="docs/images/search-light.png" alt="Eşleşen projeyi, kartı ve proje wiki'si sayfalarını gösteren arama penceresi"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/pomodoro-dark.png"><img src="docs/images/pomodoro-light.png" alt="Pomodoro çalışma alanı: bugünün görevleri, sayaç kadranı ve görev listesi"></picture> |
| Arama | Pomodoro çalışma alanı (isteğe bağlı) |

Görseller kurgusal veriyle `npm run screenshots`, demo ise `npm run demo:gif` komutuyla üretilir
(konuşma kurgudur, `cairn` komutları gerçektir).

## Güvenlik modeli

Web arayüzü yalnız `127.0.0.1` ve `::1` üzerinde, anahtarınızdan türetilen özel bir `*.cairnboard.localhost`
adresinde dinler. Her sayfa oturum çerezi ister; anahtar veri klasöründe değil, kullanıcı durum klasörünüzde
durur. Yalnız sahibin çalıştırması gereken komutlar (proje silme, başkasının kartını devralma, ayar değiştirme,
ajan yeteneğini kurma) onay ister ve bilinen bir kodlama ajanı kabuğunda çalışmayı reddeder. Ayrıntı:
[Web arayüzü](docs/tr/web-arayuzu.md) ve [SECURITY.md](SECURITY.md).

## Belgeler

- [Web arayüzü](docs/tr/web-arayuzu.md): adres ve giriş, okuma API'si, ajan panosu, isteğe bağlı araç listesi
- [CLI](docs/tr/cli.md): kurulum, veri klasörü, ajan iş akışı, JSON çıktısı ve çıkış kodları
- [Wiki](docs/tr/wiki.md): bağlam paketi, kaynak alma, denetim, anmalar, Claude Code kancası
- [Ayarlar](docs/tr/ayarlar.md): değişiklik izi, farklar, canlı güncelleme, anmalar
- [Yol haritası](ROADMAP.md) · [Değişiklik günlüğü](CHANGELOG.md) · [Katkı](CONTRIBUTING.md) · [Tasarım](DESIGN.md)

## Lisans

[MIT](LICENSE)
