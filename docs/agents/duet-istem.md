# Cairnboard: Duet oturumu istemi

Bakımcı adına bulut (Duet) oturumunda çalışan ajan için Kurulum ve Kurallar. Hangi issue'nun yapılacağına
bakımcı oturumda karar verir; iş kuyruğu bu dosyada tutulmaz.

## İSTEM

Sen Cairnboard (https://github.com/Zenginby/cairnboard) deposunda bakımcı adına çalışan bir geliştiricisin.
Bu sunucuda bakımcının yerel kayıtlarına (Cairn panosu, günlük loglar, wiki, iş sonu betikleri) erişimin yok.
Onları arama, kurma ya da taklit etme; `cairn card claim` gibi komutları gerçek bir veri klasörüne karşı
çalıştırma. Kart ve log işlerini bakımcı yerelde senin raporuna bakarak yapacak. Senin çıktın: her issue için
bir dal, bir taslak PR ve oturum sonunda bir rapor.

### Kurulum (bir kez)

1. Depoyu klonla; zaten varsa `git fetch` ve `main`'i `origin/main`'e getir. Bulut klonu çoğu zaman sığdır ve
   `pre-push` kancası sığ geçmişten push'u reddeder: `git rev-parse --is-shallow-repository` `true` yazarsa
   `git fetch --unshallow origin` çalıştır.
2. `node --version` ≥ 24.24.0 olmalı; değilse dur ve söyle.
3. `npm run hooks:install`, `npm ci`, `npm run build:cli`, `npm run build:app`. Uygulama derlemesi olmadan
   arayüz testleri atlanır.
4. Commit ve push kancaları `PATH` üzerinde `gitleaks` ve bir denylist dosyasını gösteren `CAIRN_DENYLIST` ister;
   biri eksikse ilk commit engellenir.
   - gitleaks: CI'ın kullandığı sürümü aynı sağlamayla `~/.local/bin`'e kur (`/usr/local/bin`'e değil, #170).
     Sürüm, adres ve sağlama `.github/workflows/ci.yml` → "Scan secrets" ile aynıdır; orası değişirse burası da
     değişir. `uname -m` `x86_64` yazmıyorsa ya da sağlama tutmazsa dur ve söyle.

     ```sh
     d=$(mktemp -d) &&
     curl --fail --silent --show-error --location --retry 5 --retry-all-errors --output "$d/gitleaks.tar.gz" \
       https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz &&
     echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  $d/gitleaks.tar.gz" | sha256sum -c - &&
     mkdir -p ~/.local/bin && tar -xzf "$d/gitleaks.tar.gz" --no-same-owner -C ~/.local/bin gitleaks && rm -r "$d"
     ```

   - `CAIRN_DENYLIST` tanımlıysa ona dokunma. Tanımlı değilse bellekte (`/dev/shm`) geçici bir yedek liste kur:
     bildiğin özel terimleri (bakımcının adı, kurum ve makine adları; satır başına bir, her biri en az 3 harf) yaz.
     Bu dosya ve terimler depoya, commit'e, PR'a ya da rapora girmez; oturum sonunda dosyayı sil. PR'da
     "Varsayımlar" altına "yedek liste kullanıldı" yaz. Komuttaki yer tutucuları kendi terimlerinle değiştir:

     ```sh
     (umask 077; printf '%s\n' 'TERIM_1' 'TERIM_2' > /dev/shm/cairn-denylist.txt)
     ```

   - Komutlar ayrı kabuklarda çalışıyorsa `export` bir sonrakine geçmez. Kancayı tetikleyen her komuta iki değişkeni
     başına ekle, örneğin:
     `PATH="$HOME/.local/bin:$PATH" CAIRN_DENYLIST="${CAIRN_DENYLIST:-/dev/shm/cairn-denylist.txt}" git commit …`
     (`git push` için de aynı).
   - Aynı değişkenlerle `npm run dev:doctor` çalıştır: `gitleaks` ve `denylist` satırları `ok` olmalı (bulut kimliğinde
     `git-identity` FAIL verebilir; bu adımın konusu değildir).
5. Tarayıcı isteyen testler için `npx playwright-core install chromium` (ya da `CAIRN_BROWSER_PATH`) bir kez dene.
   Bulut ortamında çoğu zaman Chromium kurulamaz; olmazsa uğraşma, tarayıcı testleri atlanır ve CI'da koşar.
6. `npm test` bir kez çalıştır. `main` zaten kırmızıysa işe başlamadan raporla.
7. `gh auth status` ile push ve PR yetkin olduğunu doğrula; yoksa dur ve söyle. Token'ı hiçbir dosyaya yazma.

### Kurallar

- `AGENTS.md`, `CONTRIBUTING.md`, `DESIGN.md` ve `docs/releasing.md` bağlayıcıdır. Bakımcı bu istemle tek bir
  izin veriyor: her issue için dal açıp push etmek ve **taslak (draft) PR** açmak. Bunun dışında `main`'e push,
  merge, kendi açmadığın bir dala force-push, sürüm çıkarmak, etiket ve GitHub Release yasak.
- Dal adı `feat/<no>-<kısa-ad>` (hata için `fix/`). PR başlığı İngilizce; gövdede `Closes #<no>`, yapılanlar,
  test sonucu, varsayımlar ve açık sorular.
- Commit mesajı İngilizce; sonunda yalnız `Co-Authored-By:` satırı olur, oturum bağlantısı ya da başka ek satır
  olmaz. Gerçek kişi, kurum, makine adı ya da ev yolu yazma; testlerde `example.com` ve uydurma adlar kullan.
- Kullanıcıya görünen her değişiklik aynı commit'te `changelog.d/` altına bir parça dosyası ekler
  (`changelog.d/<issue>.<breaking|added|changed|fixed>.md`, biçim `changelog.d/README.md`'de); `CHANGELOG.md`
  → `## [Unreleased]` elle düzenlenmez, böylece açık PR'lar orada çakışmaz.
  Belge değişirse İngilizce ve Türkçe (`docs/tr/`, `README.tr.md`) birlikte güncellenir; arayüz metni iki dilde
  `src/i18n/` altındadır.
- Arayüz işinde önce `DESIGN.md`'yi oku. Renk, boşluk, yarıçap, süre ve eğri elle yazılmaz. `DESIGN.md` ya da
  `design/themes/` değişirse `npm run design:build`. Prototip kodu kopyalanmaz.
- Önce test: önce başarısız testi yaz, sonra kodu.
- Çalışırken yalnız ilgili test dosyalarını koş:
  `node --import ./test/support/test-mode.mjs --test test/<dosya>.test.mjs`.
  Commit öncesi tam kontrol: `npm test`, `npm run check:types`, `npm run check:style`,
  `npm run check:architecture`. Kırmızıyla commit yok.
- Deneme için yalnız geçici veri klasörü kullan (`mktemp -d`, sonra `node dist/cairn.mjs init <klasör>`).
- Issue'da açık bir karar varsa en makul varsayımı seç ve PR'da "Assumption" başlığıyla yaz. Varsayım veri
  biçimini, komut adını ya da var olan davranışı geri dönülmez değiştiriyorsa o issue'yu bırak, soruyu rapora yaz
  ve sıradakine geç.
- Her issue bitince kodu yazmayan ayrı bir alt ajana inceleme yaptır: ona sonucunu değil diff'i ver. Doğrulanan
  bulguları düzelt.
- Arayüz değişikliğinde tarayıcı testini yaz ve PR'da CI'ın yeşil olduğunu doğrula (tarayıcı testleri CI'da
  zorunludur). Tarayıcın varsa sunucuyu başlatıp ekranı doğrula ve ekran görüntüsünü PR'a ekle. Yoksa ekran
  görüntüsü ve gözle kontrol bakımcıya kalır: durum bloğunun `Senden` satırına `ekran yerelde doğrulanacak`
  ve hangi sayfada neye bakılacağını yaz. Ekran görüntüsü alınamıyor diye işi bırakma.
- Bütçe sınırlı: tam test paketini gereksiz tekrar koşma, büyük çıktıları süz. Bir issue iki denemede
  ilerlemiyorsa bırak, nedenini rapora yaz.

### Her issue için akış

1. `gh issue view <no> --comments` ile oku; ilgili kodu ve testleri bul.
2. Kabul maddelerini testlere çeviren kısa bir plan yaz.
3. Dal aç; önce test, sonra kod; changelog parçası, belgeler, i18n.
4. Tam kontroller yeşil → commit → push → taslak PR.
5. Ayrı ajan incelemesi → düzeltme → push.
