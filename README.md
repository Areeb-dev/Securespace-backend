# SecureSpace Backend - Express.js API

Express.js backend server handling Stripe integration and Firestore database management.

## Features

- ✅ RESTful API with Express.js
- ✅ Stripe checkout session creation
- ✅ Stripe webhook handling
- ✅ Firebase Admin SDK integration
- ✅ JWT token verification
- ✅ Rate limiting
- ✅ Security headers (Helmet)
- ✅ CORS support

## Tech Stack

- **Express.js** - Web framework
- **Stripe** - Payment processing
- **Firebase Admin** - Database & auth
- **Helmet** - Security headers
- **CORS** - Cross-origin requests
- **express-rate-limit** - Rate limiting

## Installation

```bash
npm install
```

## Configuration

Create `.env` file:

```bash
PORT=5000
NODE_ENV=development
FRONTEND_URL=http://localhost:3000

STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRICE_STARTER=price_...
STRIPE_PRICE_PRO=price_...
STRIPE_PRICE_ENTERPRISE=price_...

FIREBASE_SERVICE_ACCOUNT={"type":"service_account"...}
```

## Running

### Development

```bash
npm run dev
```

### Production

```bash
npm start
```

## API Endpoints

### Public

#### Health Check
```
GET /api/health
```

Response:
```json
{
  "status": "ok",
  "timestamp": "2026-01-03T..."
}
```

### Protected Endpoints

All protected endpoints require `Authorization: Bearer <firebase_token>` header.

#### Create Checkout Session
```
POST /api/create-checkout-session
```

Body:
```json
{
  "priceId": "price_..."
}
```

Response:
```json
{
  "sessionId": "cs_...",
  "url": "https://checkout.stripe.com/..."
}
```

#### Get Subscription Status
```
GET /api/subscription/status
```

Response:
```json
{
  "subscription": {
    "status": "active",
    "plan": "pro",
    "currentPeriodEnd": "2026-02-01"
  }
}
```

#### Cancel Subscription
```
POST /api/subscription/cancel
```

Response:
```json
{
  "success": true,
  "message": "Subscription canceled"
}
```

#### Update Subscription
```
POST /api/subscription/update
```

Body:
```json
{
  "newPriceId": "price_..."
}
```

#### Create Portal Session
```
POST /api/create-portal-session
```

Response:
```json
{
  "url": "https://billing.stripe.com/..."
}
```

### Webhooks

#### Stripe Webhook
```
POST /api/webhooks/stripe
```

Handles:
- `checkout.session.completed`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`
- `invoice.payment_succeeded`
- `invoice.payment_failed`

## Webhook Setup

### Local Development

Use Stripe CLI:

```bash
stripe listen --forward-to localhost:5000/api/webhooks/stripe
```

Copy the webhook signing secret to `.env`:
```
STRIPE_WEBHOOK_SECRET=whsec_...
```

### Production

1. Add endpoint in Stripe Dashboard
2. URL: `https://your-api.com/api/webhooks/stripe`
3. Select events listed above
4. Copy signing secret to environment variables

## Error Handling

All errors return:
```json
{
  "error": "Error message"
}
```

HTTP status codes:
- `200` - Success
- `400` - Bad request
- `401` - Unauthorized
- `404` - Not found
- `500` - Server error

## Security

- **Helmet** - Security headers
- **CORS** - Configured for frontend origin
- **Rate Limiting** - 100 requests per 15 minutes
- **JWT Verification** - Firebase token validation
- **Webhook Signature** - Stripe webhook verification

## Deployment

### Railway

```bash
railway init
railway up
```

### Heroku

```bash
heroku create
git push heroku main
```

### Docker

```dockerfile
FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --only=production
COPY . .
EXPOSE 5000
CMD ["node", "server.js"]
```

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Server port (default: 5000) |
| `NODE_ENV` | No | Environment (development/production) |
| `FRONTEND_URL` | Yes | Frontend URL for CORS |
| `STRIPE_SECRET_KEY` | Yes | Stripe secret key |
| `STRIPE_WEBHOOK_SECRET` | Yes | Stripe webhook signing secret |
| `STRIPE_PRICE_STARTER` | Yes | Starter plan price ID |
| `STRIPE_PRICE_PRO` | Yes | Pro plan price ID |
| `STRIPE_PRICE_ENTERPRISE` | Yes | Enterprise plan price ID |
| `FIREBASE_SERVICE_ACCOUNT` | Yes | Firebase service account JSON |

## Troubleshooting

### Port already in use

```bash
# Find process using port 5000
lsof -ti:5000

# Kill process
kill -9 $(lsof -ti:5000)
```

### Firebase connection error

Verify service account JSON is valid:
```bash
node -e "console.log(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT))"
```

### Webhook signature verification failed

Check webhook secret matches Stripe dashboard:
```bash
echo $STRIPE_WEBHOOK_SECRET
```

## Development Tips

### Hot Reload

Use nodemon for auto-restart:
```bash
npm run dev
```

### Debug Logging

Add to server.js:
```javascript
app.use((req, res, next) => {
  console.log(`${req.method} ${req.path}`)
  next()
})
```

### Test Webhook Locally

```bash
# Terminal 1: Start server
npm run dev

# Terminal 2: Forward webhooks
stripe listen --forward-to localhost:5000/api/webhooks/stripe
```

## License

MIT
