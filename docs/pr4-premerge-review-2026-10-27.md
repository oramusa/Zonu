# AppraisalIQ PR #4 — merge öncesi son inceleme

Tarih: **27 Ekim 2026, America/New_York**. Repository: `oramusa/Zonu`.

## İncelenen sürüm ve karar

Başlangıçta GitHub yeniden kontrol edildi:

- PR #4: açık/draft, head **913209de00114580083dc4385906c617b20d2801**; beklenen head ile aynı.
- Main: **d5a689d8a71d4ae67dc0b26a4518378ab8150401**; PR başlangıçta çakışmasız.
- Yerel kaynakların 137 blob'u head ile eşleştirildi. Değişmeyen büyük
  `cross_reference_guide.csv` yerelde yoktu; okunmuş/test edilmiş sayılmadı.
  Yayın GitHub'ın mevcut ağacı üzerinden yalnızca değişen dosyaları ekler;
  bu CSV korunur. Kullanıcının Mac çalışma ağacına erişilmedi/değiştirilmedi.

Bu dosyayla aynı commit, küçük inceleme düzeltmelerini içeren yeni adaydır;
kesin SHA PR head'inde ve teslim mesajında verilir. Main ve diğer PR'ler
değiştirilmedi. Merge/deploy/live migration yapılmadı.

**Karar: Bu düzeltmelerden sonra kod merge edilebilir.** Bu bir müşteri
kullanımına/ödeme açılışına onay değildir. Aşağıdaki Stripe tekrar teslim
kusuru main'de de var; bu PR'nin getirdiği regresyon değildir. Canlı ödeme
kullanımı bu kusur düzeltilip doğrulanana kadar beklemelidir. Main'e merge
otomatik deployment başlatıyorsa merge öncesinde bu operasyonel bağ ayrıca
kontrol edilmelidir; burada böyle bir deployment tetiklenmedi veya doğrulanmadı.

## Bulunan ve düzeltilen somut hatalar

| Bulgu | Önceki davranış / kanıt | Küçük düzeltme |
|---|---|---|
| P1: eski null-score kayıtta frontend fallback | `qualityScore:null`, `_scoreDetail` yok, boş comps → frontend `computeScore` score 0 / approve üretti; yeni test önce başarısız oldu | Eksik sunucu skoru yeniden sayısallaştırılmıyor; null/review ve yetersiz veri değerlendirmesi korunuyor. Başlık da null'u düşük risk diye özetlemiyor |
| P2: adresin istek sırasında başka hesaba geçmesi | HTTP testinde auth okumasından sonra adres değiştirildi, eski adres başka kullanıcıca doğrulandı; eski isteğin email-temelli sorgusu yeni kullanıcının doğrulamasını kullanarak raporu döndürdü | Her iki shared-history sorgusu ve `isSharedWithUser` doğrudan authenticated user ID'ye bağlı. Değişmiş adres başka principal'dan kanıt ödünç alamıyor |
| P2: sayısal taşma | 400 basamaklı kritik sayısal stringler Infinity'ye dönüştüğü halde positive kabul edildi; gerçek backend scorer 0/approve üretti | Stringden çevrilen sayı için `Number.isFinite` zorunlu; sonuç null/review |

Adres yarışı kontrollü bir email-change/administrative SQL interleaving ile
yeniden üretildi; uygulamada mevcut self-service email-change endpoint'i
bulunduğu iddia edilmiyor. Eşzamanlı adres değişimi için istenen kimlik
bağının eksikliği giderildi. Sonraki eski-session isteği de auth_version ile
401 alıyor. Önceden indirilmiş veriyi geri alma iddiası yoktur.

Üç davranış önce başarısız testlerle gösterildi; düzeltmelerden sonra geçti.
Yeni özellik, fiyat/eşik değişikliği veya kapsamlı refactor yapılmadı.

## Altı inceleme alanı

### 1. E-posta doğrulaması ve erişim

`createEmailVerification` ve `consumeEmailVerification` kullanıcı satırını
transaction içinde kilitliyor. Token consume koşulu user ID + current email +
unused + expiry içeriyor; token tüketimi ve verified-email güncellemesi tek
transaction'da commit ediliyor. Yazma hatası enjekte edilen yeni testte token
kullanılmamış ve hesap doğrulanmamış kaldı; tekrar tüketim sonra başarılı oldu.
Yanlış hesap, eski link, replay, expiry, eşzamanlı tüketim ve email-change
oturum iptali mevcut testlerde incelendi. PGlite adaptörü istemcileri sıraya
koyar; bu gerçek PostgreSQL lock contention testi değildir.

Sunucu, istemcinin `emailVerified` iddiasına güvenmiyor. Doğrulama alanları
mevcut kullanıcılara otomatik atanmaz. Email değişimi trigger'ı verification
alanlarını ve açık linkleri iptal edip auth_version artırıyor. Request anında
email reassignment açığı yukarıdaki ID bağıyla kapatıldı.

Erişim envanteri: `/history/shared`, `/history/shared-with-me` doğrulanmış
alıcıya bağlı; `/history`, CSV, bias-review ve `/analyze/:id` owner scope'unda;
recipient yönetimi ve PDF export owner-only. Doğrulanmak alıcıya owner PDF
yetkisi kazandırmaz. Print-data için 5 dakikalık, rapora/purpose'a bağlı token
yalnızca owner export kontrolünden sonra üretilir; normal oturum yerine
kullanılamaz. Owner kendi raporunu email doğrulamadan görebilir. Bu sınırlar
değiştirilmedi; paylaşım iptali test edildi.

### 2. Kullanım hakları

PDF single ve frontend batch-mode aynı `/analyze` kapısını, tek/çoklu UAD
aynı `/uad` kapısını kullanır. `/bulk` PDF ve UAD sub-ZIP yolları ayrıca
incelendi. Plan/organizational Team tek başına hak vermez. Mevcut Individual
Bulk API yasağı korunur. Self-service N dosya rezervasyonu account row lock
altında all-or-nothing; included hak önce, mevcut kredi sonra kullanılır.

Yeni mixed test: 1 included + 600 cent kredi ile 3 dosya reddedildi; sayaç,
bakiye ve ledger değişmedi. 2 dosya sonra başarıyla 1 included + 1 kredi
kullandı; active subscription alanı korundu. Suspended hesap reddedildi.
Önceki testler tek kalan hak/kredi için paralel istekleri ve Team bypass'ını
kontrol ediyor; gerçek çok bağlantılı PostgreSQL rekabeti Mac'te ayrıca kalır.

Active, idari olarak provision edilmiş invoiced akış ve mevcut bulk credit
debiti korunur. Pricing sabitleri ve ödeme kodu değiştirilmedi. Başarıyla
rezerve edilmiş işin sağlayıcı/işleme hatası sonrası otomatik iadesi repository'de
yoktu; bu PR yeni iade politikası icat etmiyor. Kapasite reddi rollback'i ile
sağlayıcı hatası sonrası iade ayrı konulardır.

### 3. Skorsuz sonuçlar

Yeni backend sonucu null/review/insufficient-data olarak saklanıyor. CSV boş
skor hücresi üretir; ortalama null'u 0 saymaz. Ekran, geçmiş, batch badge ve
PDF veri yükleyicileri incelendi. Eski `_scoreDetail`-siz null kaydın fallback
hatası düzeltildi. Batch render testi null/review ile gerçek 0/approve'ı ayrı
doğrular; geçerli sıfır skor korunur.

Gerçek headless-shell PDF export akışına eski kayıt senaryosu eklendi:
sentetik SQL sonucundan `_scoreDetail`/assessment kaldırıldı; gerçek print
loader ve renderer PDF üretti. Metinde **Not scored / No risk score** var,
**Lower Score Band** yok. İlk sayfa rasterize edilerek görsel kontrol edildi.
Bu işlem yalnızca sentetik kaydı değiştirdi; tarihsel müşteri kayıtları
yeniden skorlanmadı.

### 4. PDF + policy/provenance

Queue ve bulk poller `finalizePdfAnalysis` sonrasında `attachPolicyReview`
çağırıyor. UAD ve bulk-UAD de aynı policy/provenance katmanını kullanıyor.
Bulk'ta önceden mevcut olmayan başvuru geçmişi uydurulmuyor; bağlam unknown
kalabilir. GSE/FHA/Seller ayrımı ve advisory statü korunuyor.

Bu incelemede `submissionPolicy.js`, `fhaSubmissionPolicy.js`, `policyReview.js`,
`scoring.js`, queue/poller, ZIP güvenliği, authentication ve proposal profile
değiştirilmedi. Altı resmi örnek XML, policy ve Fair Housing regresyonları
suite içinde geçti. Tam UAD/FHA sertifikasyonu veya provider doğruluğu sonucu
çıkarılmadı.

### 5. Migration

`20261026_email_verification.sql` değiştirilmedi. Yeni test, verification
alanları olmayan dolu legacy tabloları kurdu; kullanıcı/auth version/parola
hash'i, analiz JSON/skoru, kredi ve abonelik snapshot'larını karşılaştırdı.
Migration iki kez uygulandı; bunlar korundu, kullanıcı unverified kaldı.
Sonradan geçerli verification kaydı oluşturulup migration tekrarlandığında
da verification korunuyor. Test PGlite üzerinde, canlı PostgreSQL üzerinde değil.

**20261007_auth_version.sql önkoşulu kontrol edilmeli; yeni verification
migration backend başlamadan önce uygulanmalı.** Frontend/backend birlikte
yayınlanmalı; eski incoming-share kullanıcıları bir kez adres doğrular.
Yeni feature flag/secret yok; mevcut Resend ayarları kullanılır.

### 6. Stripe webhook idempotency — doğrulandı, değiştirilmedi

`routes/billing.js` imzayı kontrol ediyor; ancak payment-mode
`checkout.session.completed` her seferinde `addCredits` çağırıyor.
`addCredits` bakiyeyi artırıp yeni ledger satırı yazar; event/session unique
işlenmiş kaydı veya dedup kontrolü yok. Schema/diğer kodda da bu yol için
koruma bulunmadı.

`node validation/stripeWebhookReplayObservation.mjs` ile gerçek yerel Stripe
HMAC doğrulaması, gerçek HTTP ve sentetik SQL kullanıldı. Aynı event ID ve
aynı Checkout session için iki geçerli imzalı teslim → **200,200**;
tek 1.200 cent payment → **2.400 cent bakiye, 2 ledger satırı**. Gerçek
Checkout/payment/Stripe network çağrısı yapılmadı. Bu diagnostic, bilinen
kusurun mevcut olduğunu doğrular; bir idempotency başarı testi değildir.

Bu hata geçerli teslimin retry/replay edilmesiyle fazla kredi ve dolayısıyla
fazladan kullanım verebilir. İmzasız kişinin ödeme uydurabildiği gösterilmedi.
Subscription/renewal yollarındaki koşulsuz sayaç sıfırlamaları da kodda var;
onlar için ayrı runtime replay testi yapılmadı.

**PR #4 merge engeli değil:** aynı ödeme handler'ı main'de de var ve burada
handler/`addCredits` hiç değiştirilmedi. Güvenlik düzeltmesini main'e almak
kusuru yeni oluşturmuyor. **Canlı ödeme/müşteri açılışı engeli:** event/session
idempotency ve aynı dönem renewal tekrar teslimi ayrı küçük billing düzeltmesinde
ele alınmalı. Kullanıcının talebi gereği bu incelemede ödeme kodu değiştirilmedi.

## Bugün çalıştırılan kontroller

| Kontrol | Sonuç / kanıt sınırı |
|---|---|
| Yeni 3 davranış regresyonu | Önce başarısız; sonra başarılı |
| Backend `npm test` | 342 passed, 0 failed/skipped; 5 yeni review testi |
| Frontend `npm test` | 7 passed; 2 yeni review testi |
| Frontend lint/build | Başarılı |
| Auth browser smoke | Gerçek Chromium headless-shell; login/cookie/reset/logout ve print akışı |
| Presentation smoke | Gerçek headless-shell ile print/PDF |
| `mvpFlowSmoke.mjs` | Gerçek browser/HTTP/SQL/PDF/CSV; yeni legacy-null export dahil |
| Stripe replay diagnostic | Hata yeniden üretildi: 1200 → 2400; ödeme koduna dokunulmadı |
| Veri ve kaynak kontrolü | Sentetik DB; canlı veri/abonelik/bakiye/hesap yetkisi değişmedi |

AI, email ve queue taşıyıcıları mock; PGlite gerçek SQL çalıştırsa da gerçek
Redis/worker/çok bağlantılı PostgreSQL değildir. Headless-shell gerçek PDF
render eder; production'ın default Chrome launcher'ı bu çalışmada çalıştırılmış
sayılmaz. 26 Ekim testleri bugünün sonucu olarak sunulmadı.

## Mac için kısa doğrulama planı — henüz yapılmadı

### 1. Yerel işleri koru, ayrı worktree kullan

```sh
cd ~/1004-appraisal-analyzer
git status --short --branch
git branch --show-current
git rev-parse HEAD
git fetch origin
git rev-parse origin/main
git rev-parse origin/codex/mvp-safety-integration-20261026
git worktree add --detach ../appraisaliq-pr4-check origin/codex/mvp-safety-integration-20261026
cd ../appraisaliq-pr4-check
git rev-parse HEAD
```

Son SHA teslim mesajındaki yeni head ile eşleşmeli; değişmişse durup yeniden
incele. Mevcut klasörde switch/pull/reset/stash yok. Hedef worktree klasörü
önceden varsa üzerine yazma. Yerel `.env` dosyalarını kopyalama.

### 2. Yalnızca ayrı test PostgreSQL'de migration

Yerel ayrı instance/port **127.0.0.1:55432**, yeni boş DB
`appraisaliq_pr4_check_20261027` kullan. `DATABASE_URL` yalnızca bu DB'ye
bağlansın; bu adres ve DB adı SQL çalıştırmadan doğrulanmalı.

```sh
(
set -e
node -e 'let u; try {u=new URL(process.env.DATABASE_URL)} catch {throw Error("Test DATABASE_URL eksik/gecersiz")}; if(u.hostname!=="127.0.0.1" || u.port!=="55432" || u.pathname!=="/appraisaliq_pr4_check_20261027") throw Error("Yalnizca ayri yerel PR4 test DB kullanilabilir")'
git show d5a689d8a71d4ae67dc0b26a4518378ab8150401:backend/db/schema.sql > /tmp/appraisaliq-pr4-legacy-schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /tmp/appraisaliq-pr4-legacy-schema.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/20261007_auth_version.sql
# Burada yalnızca sentetik legacy kullanıcı/analiz/account kayıtları ekle;
# ID/sayaç/hash/bakiye/abonelik snapshot'ını yerelde al.
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/20261026_email_verification.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/20261026_email_verification.sql
)
```

Snapshot eşitliği, eski kullanıcının unverified olması ve email değişiminde
verification/token/session iptali kontrol edilmeli. Bu komutlar production
DSN ile çalıştırılmamalı; mevcut uygulama DB'sine migration uygulanmamalı.

### 3. Gerçek runtime, izole portlar

- Node 24; iki klasörde lockfile ile `npm ci`. Backend testleri, frontend
  test/lint/build tekrar çalıştır. Bunlar gerçek PostgreSQL doğrulamasının yerine geçmez.
- Yeni, boş Redis instance: `redis-server --bind 127.0.0.1 --port 6380 --save "" --appendonly no`.
  `redis-cli -h 127.0.0.1 -p 6380 ping` → PONG beklenir. Mevcut 6379'u flush etme.
- Ayrı terminallerde aynı test `DATABASE_URL`, `REDIS_URL=redis://127.0.0.1:6380/0`,
  yerel test JWT secret, `FRONTEND_URL=http://127.0.0.1:5174` kullan.
  API `PORT=3002 npm start`, worker `npm run worker`; sadece test instance'ına bağlandıklarını doğrula.
  Gerçek AI/Stripe/Resend anahtarlarını bu aşamada ayarlama.
- İncelenen Vite config proxy'si **3000**'e sabit; eski Mac ayarının 3001
  olduğunu varsayma. Tracked config değiştirmeden frontend klasöründe:

```sh
node --input-type=module -e 'import {createServer} from "vite"; const s=await createServer({server:{host:"127.0.0.1",port:5174,strictPort:true,proxy:{"/api":"http://127.0.0.1:3002"}}}); await s.listen(); s.printUrls();'
```

- `http://127.0.0.1:3002/health` → 200; `/api/health` aynı endpoint değildir.
- Backend klasöründe `npx puppeteer browsers install chrome`; default
  `puppeteer.launch({headless:true})` başlat/kapat kontrolü. Ardından gerçek
  uygulamada owner PDF indirmesi yap; burada `__setBrowserForTesting` kullanma.
- Sentetik UAD ZIP → SQL history → PDF/CSV, unverified/verified/revoked share
  matrisi; email değişiminden sonra eski oturumun reddi kontrol edilmeli.
- Gerçek PostgreSQL pool'unda paralel istekler: 1 hak/0 kredi + iki upload →
  yalnızca biri tüketmeli; 1 hak/1 kredi + 3 dosya bulk → hiç tüketilmemeli.
  Aynı sentetik verification token'ı iki ayrı bağlantıdan tüket → tek başarı.
- Redis PONG ve worker'ın başlaması tek başına PDF job roundtrip kanıtı değil.
  Gerçek Redis/worker roundtrip'i önce sentetik payload + izole mock AI transport
  ile doğrula; bunun için test harness'i gerçek Redis/PG'ye uyarlamak ayrı bir
  test adımıdır. Mevcut harness transportları mock'lar. Gerçek model çağrısını
  bu kontrollerde yanlışlıkla başlatma.

### 4. Yetkili PDF kaynak–çıktı karşılaştırması

Gerçek dosyaları GitHub'a koyma. Önce mevcut çıktılarla yerelde karşılaştır;
yeni ücretli AI extraction için ayrıca izin al. Uygun örnek seti: standart
1004/refinance (subject purchase price boş), negatif adjustment, taranmış PDF,
blank comp sütunları, kaynak sayfa sonuna taşan anlatım; diğer form/property
türlerini destekleniyor varsayma. Aynı kaynak için alanları elle kaydet:

| Dosya/izin referansı | Alan / kaynak sayfa-hücre | Kaynak değeri | Çıkarılan değer | Ekran/geçmiş | PDF/CSV | Sonuç |
|---|---|---|---|---|---|---|
| Yerel anonim ID | Subject GLA / Site ayrı | Doldurulacak | Doldurulacak | Doldurulacak | Doldurulacak | Yapılmadı |
| Yerel anonim ID | Her comp: price/GLA/printed rate | Doldurulacak | Doldurulacak | Doldurulacak | Doldurulacak | Yapılmadı |
| Yerel anonim ID | Net/gross adjustment ve negatif işaret | Doldurulacak | Doldurulacak | Doldurulacak | Doldurulacak | Yapılmadı |
| Yerel anonim ID | HBU dört test / açıklama; FHA/GSE bağlamı | Doldurulacak | Doldurulacak | Doldurulacak | Doldurulacak | Yapılmadı |
| Yerel anonim ID | Eksik kritik alan | Gerçekte eksik | Doldurulacak | Null / review beklenir | Not scored / CSV boş | Yapılmadı |

CSV mevcut haliyle geçmiş özeti; bütün GLA/HBU ayrıntılarını içermesi beklenmez.
Kaynak kesin değilse skoru onaylama; “model doğru” sonucunu aritmetikten çıkarma.

### 5. Gerçek e-posta testi için ayrı izin

Önce yazılı olarak **test alıcı adresi, en çok kaç gönderim, test zaman aralığı**
onaylanmalı. Sonra yalnızca test backend'inde Resend hesabı/doğrulanmış sender
domain'i, `RESEND_API_KEY`, `AUTH_EMAIL_FROM`, doğru `FRONTEND_URL` ayarlanmalı
(production modu kullanılıyorsa HTTPS gerekir). Gerçek delivery, spam klasörü,
doğru hesap, expiry/replay ve revoke kontrol edilmeli; bağlantı/tokenlar loga
ve rapora alınmamalı. Bu izin henüz alınmadı ve gerçek e-posta gönderilmedi.

## Merge engelleri ve sonraki sınır

Başlangıç adayında yeniden üretilen üç kod kusuru bu commit'te kapalıdır.
Yeni aday için açık PR-kaynaklı merge engeli bulunmadı. Draft statüsü otomatik
olarak kaldırılmadı. Canlı Stripe düzeltmesi, yetkili gerçek PDF accuracy seti,
gerçek delivery ve hedef runtime testleri müşteri kullanımından önce tamamlanmalı.
Kurumsal yönetişim, insan inceleme geçmişi ve XML export kapsam dışı kalır.

İnceleme sırasında değişen production kaynakları yalnızca
`backend/src/analysisAssessment.js`, `backend/src/db.js` (share sorguları),
`backend/src/routes/history.js`, `frontend/src/reportHelpers.js` oldu.
Ek değişiklikler yeni review testleri, legacy PDF smoke kapsamı, salt gözlem
Stripe script'i ve bu rapordur. Migration, billing handler, addCredits,
quota/price kodu ve policy/provenance kuralları değiştirilmedi.
