import { sql } from 'drizzle-orm';

/*
 * A shipment's delivery (Driver Management), in SQL on the shipments alias `s`, as the
 * Shipping Plans list, its header filters and the dashboard read it. Cancelled trips don't count.
 */

const hasContainers = sql`EXISTS (SELECT 1 FROM containers k WHERE k.shipment_id = s.id)`;
const liveTrip = sql`EXISTS (SELECT 1 FROM deliveries t WHERE t.shipment_id = s.id AND t.status <> 'CANCELLED')`;

/** What there is to deliver: its containers, or (without containers) its trips. */
export const deliveryTotalSql = sql`(CASE WHEN ${hasContainers}
    THEN (SELECT count(*) FROM containers k WHERE k.shipment_id = s.id)
    ELSE (SELECT count(*) FROM deliveries t WHERE t.shipment_id = s.id AND t.status <> 'CANCELLED')
  END)::int`;

/** How many of those are delivered. */
export const deliveryDoneSql = sql`(CASE WHEN ${hasContainers}
    THEN (SELECT count(*) FROM containers k WHERE k.shipment_id = s.id AND EXISTS (
            SELECT 1 FROM deliveries t WHERE t.shipment_id = s.id AND t.container_no = k.container_no
               AND t.status = 'DELIVERED'))
    ELSE (SELECT count(*) FROM deliveries t WHERE t.shipment_id = s.id AND t.status = 'DELIVERED')
  END)::int`;

/** SHIPMENT_DELIVERY_STATES, or NULL when no trip is planned. */
export const deliveryStateSql = sql`(CASE
    WHEN NOT ${liveTrip} THEN NULL
    WHEN ${deliveryDoneSql} >= ${deliveryTotalSql} THEN 'DELIVERED'
    WHEN EXISTS (SELECT 1 FROM deliveries t WHERE t.shipment_id = s.id
                    AND t.status IN ('PICKED_UP', 'DELIVERED')) THEN 'IN_TRANSIT'
    ELSE 'ASSIGNED'
  END)`;

/** The drivers on its live trips ("FACTORY TRUCK" for the factory's own, unnamed). */
export const deliveryDriversSql = sql`ARRAY(
    SELECT DISTINCT coalesce(nullif(t.driver_name, ''), CASE WHEN t.factory_truck THEN 'FACTORY TRUCK' END)
      FROM deliveries t WHERE t.shipment_id = s.id AND t.status <> 'CANCELLED'
       AND (nullif(t.driver_name, '') IS NOT NULL OR t.factory_truck)
     ORDER BY 1)`;

/** The truck plates on its live trips. */
export const deliveryPlatesSql = sql`ARRAY(
    SELECT DISTINCT t.plate_no FROM deliveries t
     WHERE t.shipment_id = s.id AND t.status <> 'CANCELLED' AND nullif(t.plate_no, '') IS NOT NULL
     ORDER BY 1)`;

/** The whole summary as JSON (ShipmentDeliverySummary). */
export const deliverySummarySql = sql`json_build_object(
    'state', ${deliveryStateSql}, 'delivered', ${deliveryDoneSql}, 'total', ${deliveryTotalSql},
    'drivers', ${deliveryDriversSql}, 'plates', ${deliveryPlatesSql})`;
