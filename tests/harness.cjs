// Shared by the browser tests: serves the app the way the Android side does and opens it in Chrome.
// Needs playwright-core, Chrome, and the books from make-books.py. See README.md.
const http = require('http'), fs = require('fs'), path = require('path')
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core')

const www = path.join(__dirname, '../app/src/main/assets/www')
const work = process.env.TEST_DIR || path.join(__dirname, 'tmp')
const books = name => path.join(work, name)
const shots = name => path.join(work, `${name.replace(/\.png$/, '')}.png`)
const TYPES = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', wasm: 'application/wasm' }

// Each run gets its own port, so tests can run side by side.
const port = 20000 + process.pid % 20000
http.createServer((request, response) => {
  const url = decodeURIComponent(request.url.split('?')[0])
  const file = url === '/incoming/0' ? books('novel.epub') : path.join(www, url)
  fs.readFile(file, (error, body) => {
    response.writeHead(error ? 404 : 200, { 'content-type': TYPES[file.split('.').pop()] || 'application/octet-stream', 'x-content-type-options': 'nosniff' })
    response.end(body)
  })
}).listen(port)

let passed = 0, failed = 0
const ok = (name, condition, detail = '') => {
  condition ? passed++ : failed++
  console.log(condition ? 'PASS' : 'FAIL', name, detail)
}
const chrome = { executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] }
const launch = () => chromium.launch(chrome)
const launchProfile = (folder, options) => {
  fs.rmSync(folder, { recursive: true, force: true })
  return chromium.launchPersistentContext(folder, { ...chrome, ...options })
}
const finish = async browser => {
  await browser.close()
  console.log(`${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}
process.on('unhandledRejection', error => {
  console.log('CRASH', error)
  process.exit(1)
})
module.exports = { ok, launch, launchProfile, books, shots, url: `http://localhost:${port}`, finish }
