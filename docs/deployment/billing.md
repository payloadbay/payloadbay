# Selling plans

A service that hosts Payload Bay for others can sell the Starter and Business plans through [Creem](https://www.creem.io).
Creem is the seller: it takes the payment, handles the tax and sends the invoices. Payload Bay only learns which plan an
organization has paid for. Card details never reach your server.

This is off by default. A self-hosted installation that sells nothing needs none of these settings. If it has a
[license](../editions.md#how-a-license-is-checked), it checks that at `licenses.payloadbay.dev`, not at Creem.

## Set it up

1. In Creem, create two monthly subscription products, one for Starter and one for Business.
2. Create an API key that may read and change checkouts, products, subscriptions and customers. To
   [charge extra events](#charge-extra-events), it also needs to write events.
3. Create a webhook to `<PUBLIC_URL>/api/v1/billing/webhook` with all `subscription.*` events and `checkout.completed`.
4. Set these values and recreate the containers:

| Setting                    | Value                                                        |
| -------------------------- | ------------------------------------------------------------ |
| `CREEM_API_KEY`            | The API key. Everything below is required once it is set     |
| `CREEM_WEBHOOK_SECRET`     | The signing secret of the webhook                            |
| `CREEM_PRODUCT_STARTER`    | The product ID of Starter                                    |
| `CREEM_PRODUCT_BUSINESS`   | The product ID of Business                                   |
| `PAYLOADBAY_SUPPORT_EMAIL` | The address customers see on their **Plan and billing** page |

The key decides which side of Creem is used: a key that starts with `creem_test_` only works in test mode, where no real
money moves. Products, webhooks and keys of test mode are separate from the live ones, so replace all of them together.
Try the whole flow in test mode on a separate installation first. The database remembers subscriptions by their ID, and
test subscriptions are unknown in live mode.

## Charge extra events

Without this step, new requests are rejected once the events of a plan are used up. With it, they are still accepted and
each event beyond the plan is charged afterwards. In Creem:

1. Create a meter for the event name `extra_events` that adds up the property `count`.
2. Add a usage price with this meter to the Starter and the Business product: postpaid, charged per unit, with a free
   allowance of 0. Payload Bay subtracts the events of the plan itself and reports only the ones beyond it.

Nothing needs to be set in Payload Bay: it finds the price on the product. Running subscriptions follow within a day.
Create the meter and the prices before customers can use extra events, because Creem doesn't charge what no meter counts.

Extra events are reported after every full hour. If Creem can't be reached, they are reported later and never counted
twice. Each report names its subscription, so two organizations paid by the same customer are billed separately. Creem
adds them up for the paid period of the subscription and charges them a few days after it ends, with tax on top.

Owners see the extra events of the current paid period and what they cost on **Plan and billing**. There they can also
limit them or turn them off. While a payment has failed, no extra events are accepted.

## What changes for organizations

- New organizations start on the Free plan. Existing ones keep what they have until they buy a plan.
- Owners find **Plan and billing** in the navigation of their organization. API keys can't buy or change plans.
- Prices come from Creem and can take up to 10 minutes to change on the page.
- An organization with an Enterprise plan can't buy another one, and a subscription never replaces its plan.

| Action         | Money                                         | Plan                                                           |
| -------------- | --------------------------------------------- | -------------------------------------------------------------- |
| Buy            | Charged at checkout                           | Active once the payment is confirmed                           |
| Upgrade        | The difference for the rest of the period now | Active at once                                                 |
| Downgrade      | The smaller price from the next period        | The higher plan stays until the paid period ends               |
| Cancel         | No further charge                             | Stays until the paid period ends, then Free                    |
| Payment failed | Creem tries again                             | Stays while Creem tries. Free once Creem ends the subscription |

While the payment for an upgrade is still open, the organization keeps the smaller plan it already paid for.

After a downgrade, extra events cost what they cost with the smaller plan, even while the higher plan stays.

The smaller limits of a plan apply when it starts. [Retention](retention.md) then removes completed events that are older
than the plan keeps them.

### Refunds and chargebacks

A refund or a chargeback doesn't end a subscription by itself: the organization keeps its plan and Creem charges it again
next month. If it should end, cancel the subscription in Creem as well. The organization is on Free as soon as Creem reports
the cancellation.

Invoices and the payment method are in Creem's customer portal. It shows every purchase of one email address, so only the
person who paid can open it from Payload Bay.

An organization can't be deleted while its subscription would still renew.

## When something goes wrong

A notification from Creem only says which subscription to look up. Payload Bay then asks Creem for its current state, so
repeated or late notifications do no harm. If one never arrives, the worker notices within a day, or within about an
hour after a paid period ended. While Creem can't be reached, every organization keeps its plan and events keep running.
