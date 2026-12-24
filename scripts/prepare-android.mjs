// Ajusta o projeto gerado por `npx cap add android`: ícone, abertura, versão e assinatura.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const res = 'android/app/src/main/res'
function patch(file, changes) {
  let text = readFileSync(file, 'utf8')
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`${file}: não encontrei "${from}". O modelo do Capacitor mudou?`)
    text = text.replace(from, () => to)
  }
  writeFileSync(file, text)
}

cpSync('mobile/res', res, { recursive: true })
for (const dir of readdirSync(res)) if (dir.startsWith('drawable')) rmSync(`${res}/${dir}/splash.png`, { force: true })
writeFileSync(`${res}/drawable/splash.xml`, '<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android"><solid android:color="#14161a" /></shape>\n')
patch(`${res}/values/ic_launcher_background.xml`, [['#FFFFFF', '#C6F36B']])
patch(`${res}/values/styles.xml`, [['<item name="android:background">@drawable/splash</item>', '<item name="android:background">@drawable/splash</item>\n        <item name="windowSplashScreenBackground">#14161a</item>']])
// A sessão de login não deve ir para o backup do aparelho.
patch('android/app/src/main/AndroidManifest.xml', [['android:allowBackup="true"', 'android:allowBackup="false"']])

const build = process.env.BUILD_NUMBER ?? '1'
if (!/^\d+$/.test(build)) throw new Error('BUILD_NUMBER inválido')
patch('android/app/build.gradle', [
  ['versionCode 1\n', `versionCode ${build}\n`],
  ['versionName "1.0"', `versionName "1.0.${build}"`],
  ['    buildTypes {\n        release {\n', `    signingConfigs {
        release {
            storeFile file(System.getenv("KEYSTORE_FILE"))
            storeType "PKCS12"
            storePassword System.getenv("KEYSTORE_PASSWORD")
            keyAlias "finly"
            keyPassword System.getenv("KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release
`],
])
