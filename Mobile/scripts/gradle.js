// Runs the Android Gradle build with the JDK and Android SDK used for OMI.
// Override locations with JAVA_HOME / ANDROID_HOME if they are installed elsewhere.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = path.join(mobileRoot, 'android');
const defaults = process.platform === 'win32'
  ? { java: 'C:\\Android\\jdk-21.0.13.1+2', sdk: 'C:\\Android\\sdk' }
  : { java: process.env.JAVA_HOME, sdk: path.join(process.env.HOME || '', 'Android', 'Sdk') };
const javaHome = process.env.OMI_JAVA_HOME || (fs.existsSync(defaults.java || '') ? defaults.java : process.env.JAVA_HOME);
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || defaults.sdk;

const localProperties = path.join(androidDir, 'local.properties');
if (!fs.existsSync(localProperties)) fs.writeFileSync(localProperties, `sdk.dir=${sdk.replace(/\\/gu, '\\\\').replace(/:/gu, '\\:')}\n`);

const gradlew = path.join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
const result = spawnSync(process.platform === 'win32' ? `"${gradlew}"` : gradlew, process.argv.slice(2), {
  cwd: androidDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, PATH: `${path.join(javaHome, 'bin')}${path.delimiter}${process.env.PATH}` },
});
process.exit(result.status ?? 1);
