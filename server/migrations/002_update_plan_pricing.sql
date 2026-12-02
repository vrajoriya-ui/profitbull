-- 002_update_plan_pricing.sql
-- Update default Monthly (1 Month) fee to INR 10000 and Quarterly (3 Months) fee to INR 25000

UPDATE Subscription_Plans
SET price_inr = 10000,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE code = 'MONTHLY';

UPDATE Subscription_Plans
SET price_inr = 25000,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE code = 'QUARTERLY';
