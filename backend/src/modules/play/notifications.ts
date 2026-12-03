import { Router, type RequestHandler } from "express";
import { Schema, model, Types } from "mongoose";
import { z } from "zod";
import { logger } from "../../config/logger.js";
import { ok } from "../../lib/respond.js";
import { v, validate } from "../../middleware/validate.js";

/**
 * On-site notifications for players (bell in the header). Kept generic so other Play features can use it.
 * Rows expire automatically after 60 days.
 */
export const NOTIFICATION_TYPES = ["finder_request", "finder_accepted", "finder_declined", "finder_endorsed", "coins_bonus", "quick_match_found", "tier_verified", "tier_rejected", "roster_claim", "roster_confirmed", "roster_rejected", "room_join_request", "room_join_accepted", "room_join_declined", "room_team_placed", "room_team_unplaced"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

const notificationSchema = new Schema(
  {
    player: { type: Types.ObjectId, ref: "Player", required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, maxlength: 140 },
    body: { type: String, default: "", maxlength: 240 },
    /** Site-relative link, e.g. /squad-finder?tab=mine */
    link: { type: String, default: "", maxlength: 200 },
    readAt: { type: Date },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
notificationSchema.index({ player: 1, createdAt: -1 });
notificationSchema.index({ player: 1, readAt: 1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 24 * 3600 });
export const PlayerNotificationModel = model("PlayerNotification", notificationSchema);

/** Best effort: a failed notification never breaks the action that caused it. */
export async function notify(player: Types.ObjectId | string, n: { type: NotificationType; title: string; body?: string; link?: string }): Promise<void> {
  try {
    await PlayerNotificationModel.create({ player, type: n.type, title: n.title.slice(0, 140), body: (n.body ?? "").slice(0, 240), link: n.link ?? "" });
  } catch (e) {
    logger.warn({ err: e, type: n.type }, "player notification failed");
  }
}

export async function eraseNotifications(player: Types.ObjectId) {
  await PlayerNotificationModel.deleteMany({ player });
}

const dto = (x: InstanceType<typeof PlayerNotificationModel>) => ({
  id: x.id,
  type: x.type,
  title: x.title,
  body: x.body,
  link: x.link,
  read: Boolean(x.readAt),
  createdAt: (x as unknown as { createdAt: Date }).createdAt,
});

/** Mounted under /player/notifications (session + CSRF already applied). */
export function notificationRoutes(auth: RequestHandler): Router {
  const r = Router();
  const me = (req: Parameters<RequestHandler>[0]) => req.player!._id;

  /** Cheap call for polling the bell. */
  r.get("/count", auth, async (req, res) => {
    ok(res, { unread: await PlayerNotificationModel.countDocuments({ player: me(req), readAt: null }) });
  });

  r.get("/", auth, async (req, res) => {
    const [items, unread] = await Promise.all([
      PlayerNotificationModel.find({ player: me(req) }).sort({ createdAt: -1 }).limit(30),
      PlayerNotificationModel.countDocuments({ player: me(req), readAt: null }),
    ]);
    ok(res, { items: items.map(dto), unread });
  });

  const readSchema = z.object({ ids: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(50).optional() });
  r.post("/read", auth, validate({ body: readSchema }), async (req, res) => {
    const { ids } = v<z.infer<typeof readSchema>>(req.valid.body);
    await PlayerNotificationModel.updateMany({ player: me(req), readAt: null, ...(ids ? { _id: { $in: ids } } : {}) }, { $set: { readAt: new Date() } });
    ok(res, { unread: await PlayerNotificationModel.countDocuments({ player: me(req), readAt: null }) });
  });

  return r;
}
