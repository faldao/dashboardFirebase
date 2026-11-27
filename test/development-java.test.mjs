import test from 'node:test';
import assert from 'node:assert/strict';
import {javaMajor,verifyJavaArchive,PREVIEW_JRE} from '../tools/development-java.mjs';
test('Java emulator bootstrap accepts the actual supported major and rejects old/unparseable versions',()=>{assert.equal(javaMajor('openjdk version "21.0.13" 2026-10-20'),21);assert.equal(javaMajor('java version "17.0.4"'),17);assert.equal(javaMajor('unrelated binary 21'),0);});
test('a modified runtime archive is rejected before extraction or execution',()=>{assert.throws(()=>verifyJavaArchive(Buffer.from('not-the-official-runtime')),/checksum/);assert.match(PREVIEW_JRE.url,/^https:\/\/github.com\/adoptium\/temurin21-binaries\/releases\/download\//);assert.match(PREVIEW_JRE.sha256,/^[a-f0-9]{64}$/);});
