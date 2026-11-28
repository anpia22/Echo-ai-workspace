"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import type {
  CanvasEdge,
  CanvasGroup,
  CanvasNode,
} from "../applyCanvasActions";
import {
  cloneCanvasNode,
  cloneCanvasSnapshot,
  createCanvasSnapshot,
  isEmptyCanvasSnapshot,
  validateCanvasSnapshot,
  type CanvasSnapshot,
} from "./canvasSnapshot";
import { isForOpenConversation, labelWithConversation } from "./conversationScope";
import {
  AI_ACTIVITY_EVENT,
  applyAiActivity,
  parseAiActivity,
  pruneAiActivity,
  type AiActivity,
} from "./aiActivity";
import {
  NODE_DELETED_EVENT,
  NODE_MOVED_EVENT,
  NODE_UPSERT_EVENT,
  parseNodeCollaborationEvent,
  type NodeCollaborationEvent,
  type NodePosition,
} from "./nodeEvents";
import {
  EDGE_DELETED_EVENT,
  EDGE_UPSERT_EVENT,
  cloneCanvasEdge,
  parseEdgeCollaborationEvent,
  type EdgeCollaborationEvent,
} from "./edgeEvents";
import {
  GROUP_DELETED_EVENT,
  GROUP_UPSERT_EVENT,
  cloneCanvasGroup,
  parseGroupCollaborationEvent,
  type GroupCollaborationEvent,
} from "./groupEvents";
import {
  CURSOR_MOVE_EVENT,
  parseCursorMovePayload,
  applyRemoteCursorMove,
  pruneDisconnectedCursors,
  type CursorMovePayload,
  type RemoteCursor,
} from "./cursorEvents";
import {
  FOLLOW_USER_EVENT,
  UNFOLLOW_USER_EVENT,
  VIEWPORT_UPDATE_EVENT,
  applyFollowUser,
  applyUnfollowUser,
  cloneViewport,
  isValidViewport,
  parseFollowUserPayload,
  parseUnfollowUserPayload,
  parseViewportUpdatePayload,
  type FollowUserPayload,
  type UnfollowUserPayload,
  type ViewportState,
  type ViewportUpdatePayload,
} from "./viewportEvents";
import {
  getOrCreateParticipant,
  type Participant,
} from "./participant";
import { parsePresenceState } from "./presence";
import { getRoomChannelName, getSecureRoomChannelName, type RoomId } from "./room";
import {
  getBrowserSupabaseClient,
  getBrowserSupabaseConfig,
} from "./supabase";
import {
  WEBRTC_OFFER_EVENT,
  WEBRTC_ANSWER_EVENT,
  WEBRTC_ICE_CANDIDATE_EVENT,
  MEDIA_STATE_EVENT,
  MEETING_LEAVE_EVENT,
  type MeetingSignalingEnvelope,
} from "./meeting/meetingTypes";

export type RoomConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "error";

export type CanvasSyncStatus = "idle" | "syncing" | "synced";

export type RoomConnection = {
  state: RoomConnectionState;
  message: string | null;
  channelName: string | null;
  syncStatus: CanvasSyncStatus;
  participants: Participant[];
  currentParticipant: Participant | null;
  remoteCursors: RemoteCursor[];
  followingUserId: string | null;
  followerUserIds: Set<string>;
  /** Other people whose AI request is running. */
  aiActivity: AiActivity[];
};

export type RoomChannelSyncHandlers = {
  getSnapshot: () => CanvasSnapshot;
  /** The conversation on screen. Canvas messages are only exchanged within the same one. */
  getConversationId: () => string | null;
  onRemoteSnapshot: (snapshot: CanvasSnapshot) => void;
  onRemoteNodeEvent?: (event: NodeCollaborationEvent) => void;
  onRemoteEdgeEvent?: (event: EdgeCollaborationEvent) => void;
  onRemoteGroupEvent?: (event: GroupCollaborationEvent) => void;
  onRemoteCursorMove?: (event: CursorMovePayload) => void;
  onRemoteFollowUser?: (event: FollowUserPayload) => void;
  onRemoteUnfollowUser?: (event: UnfollowUserPayload) => void;
  onRemoteViewportUpdate?: (event: ViewportUpdatePayload) => void;
  onMeetingSignal?: (payload: unknown) => void;
};

export type RoomNodeBroadcast = {
  broadcastNodeUpsert: (node: CanvasNode) => void;
  broadcastNodeDeleted: (nodeId: string) => void;
  broadcastNodeMoved: (nodeId: string, position: NodePosition) => void;
};

export type RoomEdgeBroadcast = {
  broadcastEdgeUpsert: (edge: CanvasEdge) => void;
  broadcastEdgeDeleted: (edgeId: string) => void;
};

export type RoomGroupBroadcast = {
  broadcastGroupUpsert: (group: CanvasGroup) => void;
  broadcastGroupDeleted: (groupId: string) => void;
};

export type RoomCursorBroadcast = {
  broadcastCursorMove: (x: number, y: number, timestamp?: number) => void;
};

export type RoomViewportBroadcast = {
  followUser: (leaderId: string) => void;
  unfollowUser: (leaderId?: string) => void;
  publishViewportUpdate: (viewport: ViewportState) => void;
};

export type RoomMeetingBroadcast = {
  broadcastMeetingSignal: (
    payload: MeetingSignalingEnvelope
  ) => void;
};

export type RoomAiBroadcast = {
  broadcastAiActivity: (conversationId: string, working: boolean) => void;
};

export type RoomBroadcast = RoomNodeBroadcast &
  RoomAiBroadcast &
  RoomEdgeBroadcast &
  RoomGroupBroadcast &
  RoomCursorBroadcast &
  RoomViewportBroadcast &
  RoomMeetingBroadcast;

type ActiveSubscription = {
  roomId: RoomId;
  state: Exclude<RoomConnectionState, "idle">;
  message: string;
  channelName: string;
  syncStatus: CanvasSyncStatus;
};

const IDLE_CONNECTION: RoomConnection = {
  state: "idle",
  message: null,
  channelName: null,
  syncStatus: "idle",
  participants: [],
  currentParticipant: null,
  remoteCursors: [],
  followingUserId: null,
  followerUserIds: new Set(),
  aiActivity: [],
};

const REQUEST_SYNC_EVENT = "REQUEST_SYNC";
const SYNC_STATE_EVENT = "SYNC_STATE";
const EMPTY_SNAPSHOT_WAIT_MS = 2500;
const REQUEST_SYNC_RETRY_MS = 800;

type RequestSyncPayload = {
  type: typeof REQUEST_SYNC_EVENT;
  from: string;
  roomId: string;
};

type SyncStatePayload = {
  type: typeof SYNC_STATE_EVENT;
  from: string;
  roomId: string;
  canvas: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRequestSyncPayload(value: unknown): value is RequestSyncPayload {
  if (!isRecord(value)) {
    return false;
  }

  return (
    value.type === REQUEST_SYNC_EVENT &&
    typeof value.from === "string" &&
    value.from.length > 0 &&
    typeof value.roomId === "string" &&
    value.roomId.length > 0
  );
}

function isSyncStatePayload(value: unknown): value is SyncStatePayload {
  if (!isRecord(value)) {
    return false;
  }

  return (
    value.type === SYNC_STATE_EVENT &&
    typeof value.from === "string" &&
    value.from.length > 0 &&
    typeof value.roomId === "string" &&
    value.roomId.length > 0 &&
    "canvas" in value
  );
}

type PublishContext = {
  roomId: RoomId;
  senderId: string;
};

/** Sends a canvas message labelled with the open conversation; sends nothing if there is none. */
function sendCanvasMessage(
  channel: RealtimeChannel,
  event: string,
  payload: object,
  conversationId: string | null
): void {
  const labelled = labelWithConversation(payload, conversationId);
  if (labelled) {
    void channel.send({ type: "broadcast", event, payload: labelled });
  }
}

const NOOP_BROADCAST: RoomBroadcast = {
  broadcastNodeUpsert: () => {},
  broadcastNodeDeleted: () => {},
  broadcastNodeMoved: () => {},
  broadcastEdgeUpsert: () => {},
  broadcastEdgeDeleted: () => {},
  broadcastGroupUpsert: () => {},
  broadcastGroupDeleted: () => {},
  broadcastCursorMove: () => {},
  followUser: () => {},
  unfollowUser: () => {},
  publishViewportUpdate: () => {},
  broadcastMeetingSignal: () => {},
  broadcastAiActivity: () => {},
};

export type RoomChannelOptions = {
  /**
   * The workspace the room belongs to. Signed-in users join a PRIVATE channel scoped to this
   * workspace; the database only lets that workspace's members in (P0.1 Realtime authorization).
   */
  workspaceId?: string | null;
};

export function useRoomChannel(
  roomId: RoomId | null,
  syncHandlers?: RoomChannelSyncHandlers,
  options?: RoomChannelOptions
): RoomConnection & RoomBroadcast {
  const workspaceId = options?.workspaceId ?? null;

  // Whether this browser has a signed-in session decides public (demo) or private channel.
  const [realtimeAuth, setRealtimeAuth] = useState<"unknown" | "authed" | "anon">("unknown");
  useEffect(() => {
    const client = getBrowserSupabaseClient();
    if (!client) {
      return;
    }
    let cancelled = false;
    client.auth
      .getSession()
      .then(({ data }) => {
        if (!cancelled) setRealtimeAuth(data.session ? "authed" : "anon");
      })
      .catch(() => {
        if (!cancelled) setRealtimeAuth("anon");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const secureChannel = realtimeAuth === "authed" && workspaceId !== null;

  const [trackedRoomId, setTrackedRoomId] = useState(roomId);
  const [subscription, setSubscription] = useState<ActiveSubscription | null>(
    null
  );
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [remoteCursorsMap, setRemoteCursorsMap] = useState<
    Map<string, RemoteCursor>
  >(new Map());
  const [followingUserId, setFollowingUserId] = useState<string | null>(null);
  const followingUserIdRef = useRef<string | null>(null);

  const [followerUserIds, setFollowerUserIds] = useState<Set<string>>(new Set());
  const followerUserIdsRef = useRef<Set<string>>(new Set());

  const lastAcceptedViewportTimestampRef = useRef<number>(0);
  const latestRemoteViewportRef = useRef<ViewportState | null>(null);

  const [aiActivity, setAiActivity] = useState<AiActivity[]>([]);

  // Wake up when the next entry expires.
  useEffect(() => {
    if (aiActivity.length === 0) return;
    const nextExpiry = Math.min(...aiActivity.map((a) => a.expiresAt));
    const timer = setTimeout(
      () => setAiActivity((current) => pruneAiActivity(current, Date.now())),
      Math.max(0, nextExpiry - Date.now()) + 50
    );
    return () => clearTimeout(timer);
  }, [aiActivity]);

  const currentParticipant = roomId ? getOrCreateParticipant() : null;

  const remoteCursors = useMemo(
    () => Array.from(remoteCursorsMap.values()),
    [remoteCursorsMap]
  );

  const getSnapshotRef = useRef(syncHandlers?.getSnapshot);
  const getConversationIdRef = useRef(syncHandlers?.getConversationId);
  const onRemoteSnapshotRef = useRef(syncHandlers?.onRemoteSnapshot);
  const onRemoteNodeEventRef = useRef(syncHandlers?.onRemoteNodeEvent);
  const onRemoteEdgeEventRef = useRef(syncHandlers?.onRemoteEdgeEvent);
  const onRemoteGroupEventRef = useRef(syncHandlers?.onRemoteGroupEvent);
  const onRemoteCursorMoveRef = useRef(syncHandlers?.onRemoteCursorMove);
  const onRemoteFollowUserRef = useRef(syncHandlers?.onRemoteFollowUser);
  const onRemoteUnfollowUserRef = useRef(syncHandlers?.onRemoteUnfollowUser);
  const onRemoteViewportUpdateRef = useRef(syncHandlers?.onRemoteViewportUpdate);
  const onMeetingSignalRef = useRef(syncHandlers?.onMeetingSignal);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const publishContextRef = useRef<PublishContext | null>(null);
  const subscribedRef = useRef(false);

  useEffect(() => {
    followingUserIdRef.current = followingUserId;
  }, [followingUserId]);

  useEffect(() => {
    followerUserIdsRef.current = followerUserIds;
  }, [followerUserIds]);

  useEffect(() => {
    getSnapshotRef.current = syncHandlers?.getSnapshot;
    getConversationIdRef.current = syncHandlers?.getConversationId;
    onRemoteSnapshotRef.current = syncHandlers?.onRemoteSnapshot;
    onRemoteNodeEventRef.current = syncHandlers?.onRemoteNodeEvent;
    onRemoteEdgeEventRef.current = syncHandlers?.onRemoteEdgeEvent;
    onRemoteGroupEventRef.current = syncHandlers?.onRemoteGroupEvent;
    onRemoteCursorMoveRef.current = syncHandlers?.onRemoteCursorMove;
    onRemoteFollowUserRef.current = syncHandlers?.onRemoteFollowUser;
    onRemoteUnfollowUserRef.current = syncHandlers?.onRemoteUnfollowUser;
    onRemoteViewportUpdateRef.current = syncHandlers?.onRemoteViewportUpdate;
    onMeetingSignalRef.current = syncHandlers?.onMeetingSignal;
  });

  const sessionGenerationRef = useRef<number>(0);

  if (trackedRoomId !== roomId) {
    setTrackedRoomId(roomId);
    setSubscription(null);
    setParticipants([]);
    setRemoteCursorsMap(new Map());
    setFollowingUserId(null);
    setFollowerUserIds(new Set());
    setAiActivity([]);
  }

  useEffect(() => {
    sessionGenerationRef.current += 1;
    followingUserIdRef.current = null;
    followerUserIdsRef.current = new Set();
    lastAcceptedViewportTimestampRef.current = 0;
    latestRemoteViewportRef.current = null;
  }, [roomId]);

  useEffect(() => {
    if (!roomId) {
      return;
    }

    // Wait until we know whether the user is signed in, and, when they are, until the
    // workspace is known: never fall back to the public channel for a signed-in user.
    if (realtimeAuth === "unknown" || (realtimeAuth === "authed" && workspaceId === null)) {
      return;
    }

    const participant = getOrCreateParticipant();

    const channelName =
      secureChannel && workspaceId !== null
        ? getSecureRoomChannelName(workspaceId, roomId)
        : getRoomChannelName(roomId);
    const supabase = getBrowserSupabaseClient();

    if (!supabase) {
      return;
    }
    let cancelled = false;
    let appliedRemoteSnapshot = false;
    let syncWaitTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    sessionGenerationRef.current += 1;
    const currentSessionGeneration = sessionGenerationRef.current;

    publishContextRef.current = {
      roomId,
      senderId: participant.userId,
    };

    followingUserIdRef.current = null;
    followerUserIdsRef.current = new Set();
    lastAcceptedViewportTimestampRef.current = 0;
    latestRemoteViewportRef.current = null;

    const channel = supabase.channel(channelName, {
      config: {
        // Private channels are checked against the workspace-membership policies on
        // realtime.messages for every join and message.
        private: secureChannel,
        broadcast: {
          ack: false,
          self: false,
        },
        presence: {
          key: participant.userId,
        },
      },
    });

    channelRef.current = channel;

    const inOpenConversation = (payload: unknown) =>
      isForOpenConversation(payload, getConversationIdRef.current?.() ?? null);

    const sendRequestSync = () => {
      sendCanvasMessage(
        channel,
        REQUEST_SYNC_EVENT,
        {
          type: REQUEST_SYNC_EVENT,
          from: participant.userId,
          roomId,
        },
        getConversationIdRef.current?.() ?? null
      );
    };

    const sendSyncState = () => {
      const getSnapshot = getSnapshotRef.current;

      if (!getSnapshot) {
        return;
      }

      const snapshot = createCanvasSnapshot(getSnapshot());

      sendCanvasMessage(
        channel,
        SYNC_STATE_EVENT,
        {
          type: SYNC_STATE_EVENT,
          from: participant.userId,
          roomId,
          canvas: snapshot,
        },
        getConversationIdRef.current?.() ?? null
      );
    };

    channel.on("broadcast", { event: REQUEST_SYNC_EVENT }, ({ payload }) => {
      if (cancelled || !isRequestSyncPayload(payload) || !inOpenConversation(payload)) {
        return;
      }

      if (payload.roomId !== roomId || payload.from === participant.userId) {
        return;
      }

      sendSyncState();
    });

    channel.on("broadcast", { event: SYNC_STATE_EVENT }, ({ payload }) => {
      if (cancelled || appliedRemoteSnapshot || !isSyncStatePayload(payload) || !inOpenConversation(payload)) {
        return;
      }

      if (payload.roomId !== roomId || payload.from === participant.userId) {
        return;
      }

      const snapshot = validateCanvasSnapshot(payload.canvas);

      if (!snapshot || isEmptyCanvasSnapshot(snapshot)) {
        return;
      }

      appliedRemoteSnapshot = true;

      if (syncWaitTimer !== null) {
        clearTimeout(syncWaitTimer);
        syncWaitTimer = null;
      }

      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      onRemoteSnapshotRef.current?.(cloneCanvasSnapshot(snapshot));

      setSubscription({
        roomId,
        state: "connected",
        message: "Synced",
        channelName,
        syncStatus: "synced",
      });
    });

    const handleNodeEvent = ({ payload }: { payload: unknown }) => {
      if (cancelled || !inOpenConversation(payload)) {
        return;
      }

      const event = parseNodeCollaborationEvent(payload);

      if (!event) {
        return;
      }

      if (event.roomId !== roomId || event.senderId === participant.userId) {
        return;
      }

      onRemoteNodeEventRef.current?.(event);
    };

    channel.on("broadcast", { event: NODE_UPSERT_EVENT }, handleNodeEvent);
    channel.on("broadcast", { event: NODE_DELETED_EVENT }, handleNodeEvent);
    channel.on("broadcast", { event: NODE_MOVED_EVENT }, handleNodeEvent);

    const handleEdgeEvent = ({ payload }: { payload: unknown }) => {
      if (cancelled || !inOpenConversation(payload)) {
        return;
      }

      const event = parseEdgeCollaborationEvent(payload);

      if (!event) {
        return;
      }

      if (event.roomId !== roomId || event.senderId === participant.userId) {
        return;
      }

      onRemoteEdgeEventRef.current?.(event);
    };

    channel.on("broadcast", { event: EDGE_UPSERT_EVENT }, handleEdgeEvent);
    channel.on("broadcast", { event: EDGE_DELETED_EVENT }, handleEdgeEvent);

    const handleGroupEvent = ({ payload }: { payload: unknown }) => {
      if (cancelled || !inOpenConversation(payload)) {
        return;
      }

      const event = parseGroupCollaborationEvent(payload);

      if (!event) {
        return;
      }

      if (event.roomId !== roomId || event.senderId === participant.userId) {
        return;
      }

      onRemoteGroupEventRef.current?.(event);
    };

    channel.on("broadcast", { event: GROUP_UPSERT_EVENT }, handleGroupEvent);
    channel.on("broadcast", { event: GROUP_DELETED_EVENT }, handleGroupEvent);

    // P2.2: kept for every conversation; the app shows the entries for the open one.
    channel.on("broadcast", { event: AI_ACTIVITY_EVENT }, ({ payload }) => {
      if (cancelled) return;
      const event = parseAiActivity(payload);
      if (!event || event.roomId !== roomId || event.senderId === participant.userId) return;
      setAiActivity((current) => applyAiActivity(current, event, Date.now()));
    });

    // Presence listeners
    const handlePresenceChange = () => {
      if (cancelled) {
        return;
      }

      const rawState = channel.presenceState();
      const nextParticipants = parsePresenceState(
        rawState as Record<string, unknown>
      );
      setParticipants(nextParticipants);

      // Prune cursors for participants who left
      const activeIds = new Set(nextParticipants.map((p) => p.userId));
      setAiActivity((current) => pruneAiActivity(current, Date.now(), activeIds));
      setRemoteCursorsMap((currentMap) =>
        pruneDisconnectedCursors(currentMap, activeIds)
      );

      // Prune followers who left
      setFollowerUserIds((currentFollowers) => {
        let changed = false;
        for (const followerId of currentFollowers) {
          if (!activeIds.has(followerId)) {
            changed = true;
            break;
          }
        }
        if (!changed) {
          return currentFollowers;
        }
        const next = new Set<string>();
        for (const followerId of currentFollowers) {
          if (activeIds.has(followerId)) {
            next.add(followerId);
          }
        }
        followerUserIdsRef.current = next;
        return next;
      });

      // If leader being followed left the room, stop following
      if (
        followingUserIdRef.current &&
        !activeIds.has(followingUserIdRef.current)
      ) {
        followingUserIdRef.current = null;
        setFollowingUserId(null);
      }
    };

    channel.on("presence", { event: "sync" }, handlePresenceChange);
    channel.on("presence", { event: "join" }, handlePresenceChange);
    channel.on("presence", { event: "leave" }, handlePresenceChange);

    // Cursor move listener
    const handleCursorEvent = ({ payload }: { payload: unknown }) => {
      if (cancelled) {
        return;
      }

      const event = parseCursorMovePayload(payload);
      if (!event) {
        return;
      }

      // Room isolation & self-event filtering
      if (event.roomId !== roomId || event.userId === participant.userId) {
        return;
      }

      setRemoteCursorsMap((currentMap) =>
        applyRemoteCursorMove(currentMap, event)
      );
      onRemoteCursorMoveRef.current?.(event);
    };

    channel.on("broadcast", { event: CURSOR_MOVE_EVENT }, handleCursorEvent);

    // Follow / Unfollow listeners
    const handleFollowUser = ({ payload }: { payload: unknown }) => {
      if (cancelled || sessionGenerationRef.current !== currentSessionGeneration) {
        return;
      }

      const event = parseFollowUserPayload(payload);
      if (!event) {
        return;
      }

      // Room isolation & self-filtering
      if (event.roomId !== roomId || event.followerId === participant.userId) {
        return;
      }

      // If this participant is the leader being followed
      if (event.leaderId === participant.userId) {
        setFollowerUserIds((current) => {
          const next = applyFollowUser(current, event.followerId);
          followerUserIdsRef.current = next;
          return next;
        });
        onRemoteFollowUserRef.current?.(event);
      }
    };

    const handleUnfollowUser = ({ payload }: { payload: unknown }) => {
      if (cancelled || sessionGenerationRef.current !== currentSessionGeneration) {
        return;
      }

      const event = parseUnfollowUserPayload(payload);
      if (!event) {
        return;
      }

      // Room isolation & self-filtering
      if (event.roomId !== roomId || event.followerId === participant.userId) {
        return;
      }

      // If this participant was the leader
      if (event.leaderId === participant.userId) {
        setFollowerUserIds((current) => {
          const next = applyUnfollowUser(current, event.followerId);
          followerUserIdsRef.current = next;
          return next;
        });
        onRemoteUnfollowUserRef.current?.(event);
      }
    };

    // Viewport update listener (Phase 11.3: protocol validation & delivery only, no setViewport)
    const handleViewportUpdate = ({ payload }: { payload: unknown }) => {
      if (cancelled || sessionGenerationRef.current !== currentSessionGeneration) {
        return;
      }

      const event = parseViewportUpdatePayload(payload);
      if (!event) {
        return;
      }

      // Room isolation & self-filtering
      if (event.roomId !== roomId || event.senderId === participant.userId) {
        return;
      }

      // Only accept if sender is the participant currently being followed
      if (event.senderId !== followingUserIdRef.current) {
        return;
      }

      // Stale viewport protection
      if (event.timestamp < lastAcceptedViewportTimestampRef.current) {
        return;
      }

      lastAcceptedViewportTimestampRef.current = event.timestamp;
      latestRemoteViewportRef.current = event.viewport;

      // Deliver to handler without calling ReactFlow setViewport!
      onRemoteViewportUpdateRef.current?.(event);
    };

    channel.on("broadcast", { event: FOLLOW_USER_EVENT }, handleFollowUser);
    channel.on("broadcast", { event: UNFOLLOW_USER_EVENT }, handleUnfollowUser);
    channel.on(
      "broadcast",
      { event: VIEWPORT_UPDATE_EVENT },
      handleViewportUpdate
    );

    // Meeting signaling listeners
    const handleMeetingSignal = ({ payload }: { payload: unknown }) => {
      if (cancelled) return;

      onMeetingSignalRef.current?.(payload);
    };

    channel.on(
      "broadcast",
      { event: WEBRTC_OFFER_EVENT },
      handleMeetingSignal
    );

    channel.on(
      "broadcast",
      { event: WEBRTC_ANSWER_EVENT },
      handleMeetingSignal
    );

    channel.on(
      "broadcast",
      { event: WEBRTC_ICE_CANDIDATE_EVENT },
      handleMeetingSignal
    );

    channel.on(
      "broadcast",
      { event: MEDIA_STATE_EVENT },
      handleMeetingSignal
    );

    channel.on(
      "broadcast",
      { event: MEETING_LEAVE_EVENT },
      handleMeetingSignal
    );

    let hasConnectedOnce = false;

    const handleOnline = () => {
      if (cancelled) return;
      if (hasConnectedOnce) {
        setSubscription({
          roomId,
          state: "reconnecting",
          message: "Reconnecting…",
          channelName,
          syncStatus: "idle",
        });
      }
    };

    const handleOffline = () => {
      if (cancelled) return;
      subscribedRef.current = false;
      setRemoteCursorsMap(new Map());
      setFollowingUserId(null);
      followingUserIdRef.current = null;
      setFollowerUserIds(new Set());
      followerUserIdsRef.current = new Set();
      lastAcceptedViewportTimestampRef.current = 0;
      latestRemoteViewportRef.current = null;
      setAiActivity([]);
      setSubscription({
        roomId,
        state: "disconnected",
        message: "Disconnected",
        channelName,
        syncStatus: "idle",
      });
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    channel.subscribe((status, error) => {
      if (cancelled) {
        return;
      }

      if (status === "SUBSCRIBED") {
        void channel.track({
          userId: participant.userId,
          displayName: participant.displayName,
          color: participant.color,
        });

        subscribedRef.current = true;
        appliedRemoteSnapshot = false;

        hasConnectedOnce = true;

        setSubscription({
          roomId,
          state: "connected",
          message: "Syncing...",
          channelName,
          syncStatus: "syncing",
        });

        sendRequestSync();

        if (retryTimer !== null) {
          clearTimeout(retryTimer);
        }
        retryTimer = setTimeout(() => {
          if (cancelled || appliedRemoteSnapshot) {
            return;
          }

          sendRequestSync();
        }, REQUEST_SYNC_RETRY_MS);

        if (syncWaitTimer !== null) {
          clearTimeout(syncWaitTimer);
        }
        syncWaitTimer = setTimeout(() => {
          if (cancelled || appliedRemoteSnapshot) {
            return;
          }

          setSubscription({
            roomId,
            state: "connected",
            message: "Synced",
            channelName,
            syncStatus: "synced",
          });
        }, EMPTY_SNAPSHOT_WAIT_MS);
        return;
      }

      if (
        status === "CHANNEL_ERROR" ||
        status === "TIMED_OUT" ||
        status === "CLOSED"
      ) {
        subscribedRef.current = false;
        setRemoteCursorsMap(new Map());
        setFollowingUserId(null);
        followingUserIdRef.current = null;
        setFollowerUserIds(new Set());
        followerUserIdsRef.current = new Set();
        lastAcceptedViewportTimestampRef.current = 0;
        latestRemoteViewportRef.current = null;
        setAiActivity([]);

        if (syncWaitTimer !== null) {
          clearTimeout(syncWaitTimer);
          syncWaitTimer = null;
        }

        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }

        if (hasConnectedOnce) {
          setSubscription({
            roomId,
            state: "reconnecting",
            message: "Reconnecting…",
            channelName,
            syncStatus: "idle",
          });
        } else {
          setSubscription({
            roomId,
            state: "error",
            message: error?.message?.trim() || "Connection error",
            channelName,
            syncStatus: "idle",
          });
        }
      }
    });

    return () => {
      cancelled = true;
      subscribedRef.current = false;
      channelRef.current = null;
      publishContextRef.current = null;
      setRemoteCursorsMap(new Map());
      setFollowingUserId(null);
      followingUserIdRef.current = null;
      setFollowerUserIds(new Set());
      followerUserIdsRef.current = new Set();
      lastAcceptedViewportTimestampRef.current = 0;
      latestRemoteViewportRef.current = null;

      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);

      if (syncWaitTimer !== null) {
        clearTimeout(syncWaitTimer);
      }

      if (retryTimer !== null) {
        clearTimeout(retryTimer);
      }

      void channel.untrack();
      void supabase.removeChannel(channel);
    };
  }, [roomId, realtimeAuth, workspaceId, secureChannel]);

  const broadcastNodeUpsert = useCallback((node: CanvasNode) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current) {
      return;
    }

    sendCanvasMessage(
      channel,
      NODE_UPSERT_EVENT,
      {
        type: NODE_UPSERT_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        node: cloneCanvasNode(node),
      },
      getConversationIdRef.current?.() ?? null
    );
  }, []);

  const broadcastNodeDeleted = useCallback((nodeId: string) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current || nodeId.length === 0) {
      return;
    }

    sendCanvasMessage(
      channel,
      NODE_DELETED_EVENT,
      {
        type: NODE_DELETED_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        nodeId,
      },
      getConversationIdRef.current?.() ?? null
    );
  }, []);

  const broadcastNodeMoved = useCallback(
    (nodeId: string, position: NodePosition) => {
      const channel = channelRef.current;
      const meta = publishContextRef.current;

      if (!channel || !meta || !subscribedRef.current || nodeId.length === 0) {
        return;
      }

      if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) {
        return;
      }

      sendCanvasMessage(
        channel,
        NODE_MOVED_EVENT,
        {
          type: NODE_MOVED_EVENT,
          roomId: meta.roomId,
          senderId: meta.senderId,
          nodeId,
          position: {
            x: position.x,
            y: position.y,
          },
        },
        getConversationIdRef.current?.() ?? null
      );
    },
    []
  );

  const broadcastEdgeUpsert = useCallback((edge: CanvasEdge) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current) {
      return;
    }

    sendCanvasMessage(
      channel,
      EDGE_UPSERT_EVENT,
      {
        type: EDGE_UPSERT_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        edge: cloneCanvasEdge(edge),
      },
      getConversationIdRef.current?.() ?? null
    );
  }, []);

  const broadcastEdgeDeleted = useCallback((edgeId: string) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current || edgeId.length === 0) {
      return;
    }

    sendCanvasMessage(
      channel,
      EDGE_DELETED_EVENT,
      {
        type: EDGE_DELETED_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        edgeId,
      },
      getConversationIdRef.current?.() ?? null
    );
  }, []);

  const broadcastGroupUpsert = useCallback((group: CanvasGroup) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current) {
      return;
    }

    sendCanvasMessage(
      channel,
      GROUP_UPSERT_EVENT,
      {
        type: GROUP_UPSERT_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        group: cloneCanvasGroup(group),
      },
      getConversationIdRef.current?.() ?? null
    );
  }, []);

  const broadcastGroupDeleted = useCallback((groupId: string) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current || groupId.length === 0) {
      return;
    }

    sendCanvasMessage(
      channel,
      GROUP_DELETED_EVENT,
      {
        type: GROUP_DELETED_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        groupId,
      },
      getConversationIdRef.current?.() ?? null
    );
  }, []);

  const broadcastCursorMove = useCallback(
    (x: number, y: number, timestamp?: number) => {
      const channel = channelRef.current;
      const meta = publishContextRef.current;

      if (!channel || !meta || !subscribedRef.current) {
        return;
      }

      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return;
      }

      const now =
        timestamp && Number.isFinite(timestamp) && timestamp > 0
          ? timestamp
          : Date.now();

      void channel.send({
        type: "broadcast",
        event: CURSOR_MOVE_EVENT,
        payload: {
          type: CURSOR_MOVE_EVENT,
          roomId: meta.roomId,
          userId: meta.senderId,
          senderId: meta.senderId,
          x,
          y,
          timestamp: now,
        },
      });
    },
    []
  );

  const followUser = useCallback((leaderId: string) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!leaderId || typeof leaderId !== "string" || !leaderId.trim()) {
      return;
    }

    const trimmedLeaderId = leaderId.trim();

    if (meta && trimmedLeaderId === meta.senderId) {
      return;
    }

    setFollowingUserId(trimmedLeaderId);
    followingUserIdRef.current = trimmedLeaderId;

    if (!channel || !meta || !subscribedRef.current) {
      return;
    }

    void channel.send({
      type: "broadcast",
      event: FOLLOW_USER_EVENT,
      payload: {
        type: FOLLOW_USER_EVENT,
        roomId: meta.roomId,
        leaderId: trimmedLeaderId,
        followerId: meta.senderId,
      },
    });
  }, []);

  const unfollowUser = useCallback((leaderId?: string) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    const targetLeaderId = leaderId?.trim() || followingUserIdRef.current;

    setFollowingUserId(null);
    followingUserIdRef.current = null;

    if (!targetLeaderId) {
      return;
    }

    if (!channel || !meta || !subscribedRef.current) {
      return;
    }

    void channel.send({
      type: "broadcast",
      event: UNFOLLOW_USER_EVENT,
      payload: {
        type: UNFOLLOW_USER_EVENT,
        roomId: meta.roomId,
        leaderId: targetLeaderId,
        followerId: meta.senderId,
      },
    });
  }, []);

  const publishViewportUpdate = useCallback((viewport: ViewportState) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current) {
      return;
    }

    // Followers with no followers of their own must never broadcast viewport
    if (
      followingUserIdRef.current !== null &&
      followerUserIdsRef.current.size === 0
    ) {
      return;
    }

    // Leader check: only participants with at least one active follower broadcast
    if (followerUserIdsRef.current.size === 0) {
      return;
    }

    if (!isValidViewport(viewport)) {
      return;
    }

    void channel.send({
      type: "broadcast",
      event: VIEWPORT_UPDATE_EVENT,
      payload: {
        type: VIEWPORT_UPDATE_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        viewport: cloneViewport(viewport),
        timestamp: Date.now(),
      },
    });
  }, []);

  const broadcastMeetingSignal = useCallback(
    (payload: MeetingSignalingEnvelope) => {
      const channel = channelRef.current;
      const meta = publishContextRef.current;

      if (!channel || !meta || !subscribedRef.current) return;

      if (
        payload.roomId !== meta.roomId ||
        payload.senderId !== meta.senderId
      ) {
        return;
      }

      void channel.send({
        type: "broadcast",
        event: payload.type,
        payload,
      });
    },
    []
  );

  const broadcastAiActivity = useCallback((conversationId: string, working: boolean) => {
    const channel = channelRef.current;
    const meta = publishContextRef.current;

    if (!channel || !meta || !subscribedRef.current || !conversationId) return;

    void channel.send({
      type: "broadcast",
      event: AI_ACTIVITY_EVENT,
      payload: {
        type: AI_ACTIVITY_EVENT,
        roomId: meta.roomId,
        senderId: meta.senderId,
        conversationId,
        working,
      },
    });
  }, []);

  if (!roomId) {
    return {
      ...IDLE_CONNECTION,
      ...NOOP_BROADCAST,
    };
  }

  const channelName =
    secureChannel && workspaceId !== null
      ? getSecureRoomChannelName(workspaceId, roomId)
      : getRoomChannelName(roomId);

  if (!getBrowserSupabaseConfig()) {
    return {
      state: "error",
      message: "Realtime unavailable",
      channelName,
      syncStatus: "idle",
      participants: [],
      currentParticipant: null,
      remoteCursors: [],
      followingUserId: null,
      followerUserIds: new Set(),
      aiActivity: [],
      ...NOOP_BROADCAST,
    };
  }

  if (subscription && subscription.roomId === roomId) {
    return {
      state: subscription.state,
      message: subscription.message,
      channelName: subscription.channelName,
      syncStatus: subscription.syncStatus,
      participants,
      currentParticipant,
      remoteCursors,
      followingUserId,
      followerUserIds,
      broadcastNodeUpsert,
      broadcastNodeDeleted,
      broadcastNodeMoved,
      broadcastEdgeUpsert,
      broadcastEdgeDeleted,
      broadcastGroupUpsert,
      broadcastGroupDeleted,
      broadcastCursorMove,
      followUser,
      unfollowUser,
      publishViewportUpdate,
      broadcastMeetingSignal,
      broadcastAiActivity,
      aiActivity,
    };
  }

  return {
    state: "connecting",
    message: "Connecting…",
    channelName,
    syncStatus: "idle",
    participants,
    currentParticipant,
    remoteCursors,
    followingUserId,
    followerUserIds,
    broadcastNodeUpsert,
    broadcastNodeDeleted,
    broadcastNodeMoved,
    broadcastEdgeUpsert,
    broadcastEdgeDeleted,
    broadcastGroupUpsert,
    broadcastGroupDeleted,
    broadcastCursorMove,
    followUser,
    unfollowUser,
    publishViewportUpdate,
    broadcastMeetingSignal,
    broadcastAiActivity,
    aiActivity,
  };
}
