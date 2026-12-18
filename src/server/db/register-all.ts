// Import every module that calls registerIndexes, so scripts can ensure all indexes.
import "../providers/outbox.ts";
import "../catalogue/collections.ts";
import "../security/rate-limit.ts";
import "../auth/otp.ts";
import "../auth/users.ts";
import "../auth/sessions.ts";
import "../audit.ts";
import "../prescriptions/prescriptions.ts";
import "../providers/fake-payments.ts";
import "../orders/orders.ts";
import "../payments/webhook-events.ts";
import "../notifications/outbox.ts";
import "../files/sweep.ts";
import "../privacy/requests.ts";
import "../enquiries/enquiries.ts";
import "../cart/carts.ts";
import "../orders/order-number.ts";
