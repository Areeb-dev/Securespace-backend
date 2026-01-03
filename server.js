import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import dotenv from 'dotenv'
import admin from 'firebase-admin'
import Stripe from 'stripe'

// Load environment variables
dotenv.config()

// Initialize Firebase Admin
const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
})

const db = admin.firestore()

// Initialize Stripe
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2023-10-16'
})

// Initialize Express
const app = express()
const PORT = process.env.PORT || 5000

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per windowMs
})

// Middleware
app.use(helmet())
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true
}))

// Stripe webhook needs raw body
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
  const sig = req.headers['stripe-signature']
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

  let event

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret)
  } catch (err) {
    console.error('⚠️  Webhook signature verification failed:', err.message)
    return res.status(400).send(`Webhook Error: ${err.message}`)
  }

  // Handle the event
  try {
    switch (event.type) {
      case 'checkout.session.completed':
        await handleCheckoutSessionCompleted(event.data.object)
        break
      
      case 'customer.subscription.created':
        await handleSubscriptionCreated(event.data.object)
        break
      
      case 'customer.subscription.updated':
        await handleSubscriptionUpdated(event.data.object)
        break
      
      case 'customer.subscription.deleted':
        await handleSubscriptionDeleted(event.data.object)
        break
      
      case 'invoice.payment_succeeded':
        await handleInvoicePaymentSucceeded(event.data.object)
        break
      
      case 'invoice.payment_failed':
        await handleInvoicePaymentFailed(event.data.object)
        break
      
      default:
        console.log(`Unhandled event type: ${event.type}`)
    }

    res.json({ received: true })
  } catch (error) {
    console.error('Error processing webhook:', error)
    res.status(500).json({ error: 'Webhook processing failed' })
  }
})

// JSON body parser for other routes
app.use(express.json())
app.use(limiter)

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

// Middleware to verify Firebase token
const verifyToken = async (req, res, next) => {
  const authHeader = req.headers.authorization

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: No token provided' })
  }

  const token = authHeader.split('Bearer ')[1]

  try {
    const decodedToken = await admin.auth().verifyIdToken(token)
    req.user = decodedToken
    next()
  } catch (error) {
    console.error('Error verifying token:', error)
    return res.status(401).json({ error: 'Unauthorized: Invalid token' })
  }
}

// Create Stripe checkout session
app.post('/api/create-checkout-session', verifyToken, async (req, res) => {
  try {
    const { priceId } = req.body
    const userId = req.user.uid

    if (!priceId) {
      return res.status(400).json({ error: 'Price ID is required' })
    }

    // Get user data from Firestore
    const userDoc = await db.collection('users').doc(userId).get()
    
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' })
    }

    const userData = userDoc.data()

    // Create Stripe checkout session
    const session = await stripe.checkout.sessions.create({
      customer_email: userData.email,
      payment_method_types: ['card'],
      mode: 'subscription',
      line_items: [
        {
          price: priceId,
          quantity: 1
        }
      ],
      success_url: `${process.env.FRONTEND_URL}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.FRONTEND_URL}/select-plan`,
      metadata: {
        userId: userId,
        email: userData.email,
        companyName: userData.companyName || ''
      },
      subscription_data: {
        metadata: {
          userId: userId
        }
      }
    })

    res.json({ sessionId: session.id, url: session.url })
  } catch (error) {
    console.error('Error creating checkout session:', error)
    res.status(500).json({ error: error.message })
  }
})

// Get subscription status
app.get('/api/subscription/status', verifyToken, async (req, res) => {
  try {
    const userId = req.user.uid
    const userDoc = await db.collection('users').doc(userId).get()

    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' })
    }

    const userData = userDoc.data()
    res.json({ subscription: userData.subscription || null })
  } catch (error) {
    console.error('Error getting subscription status:', error)
    res.status(500).json({ error: error.message })
  }
})

// Cancel subscription
app.post('/api/subscription/cancel', verifyToken, async (req, res) => {
  try {
    const userId = req.user.uid
    const userDoc = await db.collection('users').doc(userId).get()

    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' })
    }

    const userData = userDoc.data()
    const subscriptionId = userData.subscription?.stripeSubscriptionId

    if (!subscriptionId) {
      return res.status(400).json({ error: 'No active subscription found' })
    }

    // Cancel subscription in Stripe
    await stripe.subscriptions.cancel(subscriptionId)

    res.json({ success: true, message: 'Subscription canceled' })
  } catch (error) {
    console.error('Error canceling subscription:', error)
    res.status(500).json({ error: error.message })
  }
})

// Update subscription plan
app.post('/api/subscription/update', verifyToken, async (req, res) => {
  try {
    const { newPriceId } = req.body
    const userId = req.user.uid

    if (!newPriceId) {
      return res.status(400).json({ error: 'New price ID is required' })
    }

    const userDoc = await db.collection('users').doc(userId).get()

    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' })
    }

    const userData = userDoc.data()
    const subscriptionId = userData.subscription?.stripeSubscriptionId

    if (!subscriptionId) {
      return res.status(400).json({ error: 'No active subscription found' })
    }

    // Get current subscription
    const subscription = await stripe.subscriptions.retrieve(subscriptionId)

    // Update subscription
    await stripe.subscriptions.update(subscriptionId, {
      items: [{
        id: subscription.items.data[0].id,
        price: newPriceId
      }],
      proration_behavior: 'always_invoice'
    })

    res.json({ success: true, message: 'Subscription updated' })
  } catch (error) {
    console.error('Error updating subscription:', error)
    res.status(500).json({ error: error.message })
  }
})

// Get customer portal URL
app.post('/api/create-portal-session', verifyToken, async (req, res) => {
  try {
    const userId = req.user.uid
    const userDoc = await db.collection('users').doc(userId).get()

    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' })
    }

    const userData = userDoc.data()
    const customerId = userData.subscription?.stripeCustomerId

    if (!customerId) {
      return res.status(400).json({ error: 'No customer ID found' })
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${process.env.FRONTEND_URL}/dashboard`
    })

    res.json({ url: session.url })
  } catch (error) {
    console.error('Error creating portal session:', error)
    res.status(500).json({ error: error.message })
  }
})

// Webhook Handlers

async function handleCheckoutSessionCompleted(session) {
  const userId = session.metadata.userId

  if (!userId) {
    console.error('No userId in checkout session metadata')
    return
  }

  try {
    const subscription = await stripe.subscriptions.retrieve(session.subscription)
    const plan = getPlanFromPriceId(subscription.items.data[0].price.id)

    await db.collection('users').doc(userId).update({
      'subscription.status': 'active',
      'subscription.plan': plan,
      'subscription.stripeSubscriptionId': subscription.id,
      'subscription.stripeCustomerId': session.customer,
      'subscription.startDate': admin.firestore.FieldValue.serverTimestamp(),
      'subscription.currentPeriodEnd': new Date(subscription.current_period_end * 1000),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    })

    console.log(`✅ Subscription activated for user ${userId}`)
  } catch (error) {
    console.error('Error handling checkout session completed:', error)
  }
}

async function handleSubscriptionCreated(subscription) {
  const userId = subscription.metadata.userId

  if (!userId) {
    console.error('No userId in subscription metadata')
    return
  }

  try {
    const plan = getPlanFromPriceId(subscription.items.data[0].price.id)

    await db.collection('users').doc(userId).update({
      'subscription.status': subscription.status,
      'subscription.plan': plan,
      'subscription.stripeSubscriptionId': subscription.id,
      'subscription.currentPeriodEnd': new Date(subscription.current_period_end * 1000),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    })

    console.log(`✅ Subscription created for user ${userId}`)
  } catch (error) {
    console.error('Error handling subscription created:', error)
  }
}

async function handleSubscriptionUpdated(subscription) {
  const userId = subscription.metadata.userId

  if (!userId) {
    console.error('No userId in subscription metadata')
    return
  }

  try {
    const plan = getPlanFromPriceId(subscription.items.data[0].price.id)

    await db.collection('users').doc(userId).update({
      'subscription.status': subscription.status,
      'subscription.plan': plan,
      'subscription.currentPeriodEnd': new Date(subscription.current_period_end * 1000),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    })

    console.log(`✅ Subscription updated for user ${userId}`)
  } catch (error) {
    console.error('Error handling subscription updated:', error)
  }
}

async function handleSubscriptionDeleted(subscription) {
  const userId = subscription.metadata.userId

  if (!userId) {
    console.error('No userId in subscription metadata')
    return
  }

  try {
    await db.collection('users').doc(userId).update({
      'subscription.status': 'canceled',
      'subscription.canceledAt': admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    })

    console.log(`✅ Subscription canceled for user ${userId}`)
  } catch (error) {
    console.error('Error handling subscription deleted:', error)
  }
}

async function handleInvoicePaymentSucceeded(invoice) {
  const subscriptionId = invoice.subscription

  if (!subscriptionId) {
    return
  }

  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId)
    const userId = subscription.metadata.userId

    if (userId) {
      await db.collection('users').doc(userId).update({
        'subscription.status': 'active',
        'subscription.lastPaymentDate': admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      })

      console.log(`✅ Invoice payment succeeded for user ${userId}`)
    }
  } catch (error) {
    console.error('Error handling invoice payment succeeded:', error)
  }
}

async function handleInvoicePaymentFailed(invoice) {
  const subscriptionId = invoice.subscription

  if (!subscriptionId) {
    return
  }

  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId)
    const userId = subscription.metadata.userId

    if (userId) {
      await db.collection('users').doc(userId).update({
        'subscription.status': 'past_due',
        'subscription.lastPaymentError': admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      })

      console.log(`⚠️ Invoice payment failed for user ${userId}`)
    }
  } catch (error) {
    console.error('Error handling invoice payment failed:', error)
  }
}

// Helper function to get plan name from price ID
function getPlanFromPriceId(priceId) {
  const { STRIPE_PRICE_STARTER, STRIPE_PRICE_PRO, STRIPE_PRICE_ENTERPRISE } = process.env

  if (priceId === STRIPE_PRICE_STARTER) return 'starter'
  if (priceId === STRIPE_PRICE_PRO) return 'pro'
  if (priceId === STRIPE_PRICE_ENTERPRISE) return 'enterprise'

  return 'unknown'
}

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Server Error:', err)
  res.status(500).json({ error: 'Internal server error' })
})

// Start server
app.listen(PORT, () => {
  console.log(`🚀 SecureSpace Backend running on port ${PORT}`)
  console.log(`📡 Health check: http://localhost:${PORT}/api/health`)
  console.log(`🔒 Environment: ${process.env.NODE_ENV || 'development'}`)
})

export default app
