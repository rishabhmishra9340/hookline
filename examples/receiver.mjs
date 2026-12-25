// A small app that receives webhooks from Hookline. See GUIDE.md, "Connect your own app".
// Run: WEBHOOK_SECRET=whsec_... node examples/receiver.mjs
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

const secret = process.env.WEBHOOK_SECRET
if (!secret) throw new Error('Set WEBHOOK_SECRET to the signing secret Hookline showed you')
const key = Buffer.from(secret.replace('whsec_', ''), 'base64')
const alreadyHandled = new Set() // a real app would keep this in its database

function isGenuine(headers, body) {
  const id = headers['webhook-id']
  const timestamp = headers['webhook-timestamp']
  if (!id || !(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return false // missing or older than 5 minutes
  const expected = Buffer.from('v1,' + createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64'))
  const actual = Buffer.from(headers['webhook-signature'] ?? '')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

createServer(async (request, response) => {
  let body = ''
  for await (const chunk of request.setEncoding('utf8')) body += chunk

  if (!isGenuine(request.headers, body)) {
    console.log('Rejected: bad signature')
    return response.writeHead(401).end()
  }
  const event = JSON.parse(body)
  if (alreadyHandled.has(event.id)) {
    console.log('Skipped: already handled', event.id)
  } else {
    alreadyHandled.add(event.id)
    console.log('Received', event.type, event.data)
  }
  response.writeHead(200).end('ok') // any 2xx tells Hookline to stop retrying
}).listen(3000, () => console.log('Receiver on http://localhost:3000'))
