const mongoose = require('mongoose');

let isConnected = false;

async function connectDB() {
    if (isConnected) return;
    await mongoose.connect(process.env.MONGODB_URI);
    isConnected = true;
    console.log('✅ Connected to MongoDB');
}

// Shared shape for warnings / strikes / terminations / demotions, incl. acknowledge + appeal tracking
const punishmentFields = {
    reason: String,
    proof: String,
    date: String,
    department: String,
    oldRank: String,                     // demotions
    newRank: String,                     // demotions
    addedBy: { id: String, username: String },
    removed: Boolean,
    removedBy: String,
    removedReason: String,
    removedAt: String,
    presidential: Boolean,
    appealable: { type: Boolean, default: true },
    logChannelId: String,                // where it was logged (appeals go here too)
    logMessageId: String,
    dmFailed: Boolean,
    acknowledgedAt: Date,
    ackOverdue: Boolean,                 // flagged after 48h without acknowledging
    appealStatus: String,                // 'pending' | 'accepted' | 'denied'
    appealReason: String,
    appealProof: String,
    appealAt: Date,
    appealMessageId: String,
    appealReviewedBy: { id: String, username: String },
    appealReviewReason: String,
    appealReviewedAt: Date,
};

const staffSchema = new mongoose.Schema({
    _id: String,
    rank: String,
    warnings: [punishmentFields],
    strikes: [punishmentFields],
    terminations: [punishmentFields],
    demotions: [punishmentFields],
    blacklists: [{
        reason: String,
        date: String,
        department: String,
        addedBy: { id: String, username: String },
        removed: Boolean,
        removedBy: String,
        removedReason: String,
        removedAt: String
    }],
    notes: [{
        note: String,
        date: String,
        department: String,
        addedBy: { id: String, username: String }
    }]
}, { versionKey: false });

const reminderSchema = new mongoose.Schema({
    userId: String,
    message: String,
    fireAt: Date,
    createdAt: Date,
    createdBy: String,
    recurring: String,
    recurringMs: Number
}, { versionKey: false });

const sessionSchema = new mongoose.Schema({
    hostId: String,
    coHostId: String,
    shiftType: String,
    time: String,
    // Weekly schedule fields
    scheduledDay: String,       // 'Monday', 'Tuesday', etc.
    weekStart: String,          // 'YYYY-MM-DD' of Monday for this week
    reminderType: String,       // '24h', '12h', or '10min'
    scheduleMessageId: String,  // ID of the weekly schedule post
    // Existing fields
    announcementMessageId: String,
    announcementChannelId: String,
    requestMessageId: String,
    ownershipAlertedAt: Date,   // nobody accepted the request in time → ownership DM'd (once)
    requestChannelId: String,
    status: String,
    preSessionReminderSent: Boolean,
    sessionStarted: Boolean,
    finishCheckStarted: Boolean,
    hostConfirmed: Boolean,
    createdAt: Date,
    approvedAt: Date,
    sessionFireAt: Date,
    autoDeleteAt: Date
}, { versionKey: false });

const loaSchema = new mongoose.Schema({
    userId: String,
    username: String,
    department: String,
    reason: String,
    timeGone: String,
    returnDate: String,
    returnDateParsed: Date,
    status: String,
    messageId: String,
    channelId: String,
    logChannelId: String,
    createdAt: Date,
    approvedAt: Date,
    returnedAt: Date,           // when the LOA was closed (used to exempt staff from the session quota)
    returnReminderSent: Boolean,
    autoDeleteAt: Date
}, { versionKey: false });

const completedTrainingsSchema = new mongoose.Schema({
    _id: String,
    completedTrainings: [String]
}, { versionKey: false });

const ticketSchema = new mongoose.Schema({
    caseId: String,
    userId: String,
    category: String,
    serverId: String,
    channelId: String,
    ticketCategoryId: String,
    claimedBy: String,
    claimedByTag: String,
    status: String,
    openReason: String,
    pingRoleId: String,
    pingRoleIds: [String],
    logChannelId: String,
    repingTimeout: String,
    inactivityWarnings: { type: Number, default: 0 }, // 1 = claimer pinged (24h), 2 = leadership pinged (48h)
    inactivityWarnedAt: Date,
    ownershipAlertedAt: Date,                          // 72h idle → ownership DM'd (once)
    waitingRank: mongoose.Schema.Types.Mixed,          // ⏳ { robloxId, robloxUsername, rankId, rankName, byId, byTag, at, messageId }
    createdAt: Date,
    claimedAt: Date,
    closedAt: Date
}, { versionKey: false });

const reviewSchema = new mongoose.Schema({
    staffId: String,
    staffTag: String,
    reviewerId: String,
    reviewerTag: String,
    rating: Number,
    ticketCaseId: String,
    serverId: String,
    createdAt: Date
}, { versionKey: false });

const ticketPanelSchema = new mongoose.Schema({
    serverId: String,
    channelId: String,
    logChannelId: String,
    messageId: String,
    title: String,
    description: String,
    categories: [{
        name: String,
        pingRoleId: String,
        pingRoleIds: [String],
        emoji: String,
        description: String
    }],
    ticketCategoryId: String,
    createdAt: Date
}, { versionKey: false });

const birthdaySchema = new mongoose.Schema({
    _id: String,
    month: Number,
    day: Number,
    lastAnnouncedYear: Number
}, { versionKey: false });

const paymentSchema = new mongoose.Schema({
    offeredBy: String,
    offeredByTag: String,
    targetId: String,
    targetTag: String,
    targetDiscriminator: String,
    targetCreatedAt: Date,
    amount: Number,
    currency: String,
    description: String,
    serverId: String,
    serverName: String,
    department: String,
    logChannelId: String,
    status: String,
    counterAmount: Number,
    agreementSigned: Boolean,
    agreementSignedAt: Date,
    paid: Boolean,
    paidAt: Date,
    paidBy: String,
    paidByTag: String,
    createdAt: Date,
    robloxUsername: String,
    history: [{
        action: String,
        by: String,
        byTag: String,
        amount: Number,
        at: Date,
        note: String
    }]
}, { versionKey: false });
const checklistSchema = new mongoose.Schema({
    _id: String,
    scope: String,
    serverId: String,
    ownerId: String,
    items: [{
        text: String,
        done: Boolean,
        addedBy: String
    }]
}, { versionKey: false });


const appFormSchema = new mongoose.Schema({
    name: String,
    description: String,
    department: { type: String, default: 'General' },
    gameLink: String,
    questions: { type: [mongoose.Schema.Types.Mixed], default: [] },
    createdBy: String,
    createdByTag: String,
    logServerId: String,
    logServerName: String,
    logChannelId: String,
    logChannelName: String,
    ticketServerId: String,
    ticketServerName: String,
    ticketChannelId: String,
    ticketChannelName: String,
    createdAt: Date,
    open: { type: Boolean, default: false },
    openMessageId: String,
    openChannelId: String,
    notifyRoleId: String,
    hiringGoal: { type: Number, default: null },   // 🎯 how many people we want to hire from this form (set on the staff website)
    redirectChannelId: String,   // if set, button says "Go to #channel" instead of opening DM form
    redirectChannelName: String,
    openedById: String,          // Discord user ID of whoever ran /application open
    openedByTag: String,
    closeAt: Date,               // auto-close at this time (optional)
    closeWarningDmSent: { type: Boolean, default: false },  // true once 24h-before DM is sent
    // Custom result messages set with /appbuilder messages:
    // { accepted: { text, links: [{label,url}] }, declined: {...}, pending: {...} }
    resultMessages: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { versionKey: false });

// Tracks the pinned status board message(s) that auto-update on open/close
const appStatusBoardSchema = new mongoose.Schema({
    guildId:   String,
    channelId: String,
    messageId: String,
    updatedAt: Date
}, { versionKey: false });

const appSubmissionSchema = new mongoose.Schema({
    formId: String,
    formName: String,
    userId: String,
    userTag: String,
    answers: [String],
    status: { type: String, default: 'pending' }, // pending, passed, declined
    isResubmit: { type: Boolean, default: false },
    declineReason: String,
    declinedBy: String,
    declinedAt: Date,
    passedBy: String,
    passedAt: Date,
    logMessageId: String,
    logChannelId: String,
    submittedAt: Date,
    roblox: mongoose.Schema.Types.Mixed,  // { id, username, inGroup, rank, source } — group check at submit
    number: Number,                       // #N for this form (shown on the log post + queue)
    logMessageIds: [String],              // every message of the log post (long apps span several)
    claimedBy: String,                    // 👀 "I'm reviewing" — staff user ID
    claimedByTag: String,
    votesUp: [String],                    // 👍 staff user IDs
    votesDown: [String],                  // 👎 staff user IDs
    likelyBy: String,                     // ⭐ "Likely hire" — staff user ID who marked it
    likelyByTag: String,
    likelyAt: Date,
    likelyReason: String,                 // why they're a likely hire (optional)
    denyBy: String,                       // 🚫 "Likely deny" — staff user ID who marked it
    denyByTag: String,
    denyAt: Date,
    denyReason: String,                   // why (required)
    answerTimes: [Number],                // ms from each question being sent to the answer (typed questions only)
    aiCheck: mongoose.Schema.Types.Mixed, // 🤖 { level, score, reasons, perQ, timed, at } — a hint for reviewers, not proof
    ticketChannelId: String,              // the ticket this application is linked to (results go there)
    waitingGroupJoin: Boolean,            // passed but not in the Roblox group yet → watched every 15 min
    waitingGroupSince: Date,
    offer: mongoose.Schema.Types.Mixed       // 🔁 another position offered: { formId, formName, byId, byTag, note, at, status, staff }
}, { versionKey: false });

// The live "still waiting" list at the bottom of each application log channel
const appQueueBoardSchema = new mongoose.Schema({
    channelId: { type: String, unique: true },
    messageId: String,
    lastReminderAt: Date,                 // last "apps waiting over a day" ping (every 72h)
    reminderMessageId: String
}, { versionKey: false });
const AppQueueBoard = mongoose.models.AppQueueBoard || mongoose.model('AppQueueBoard', appQueueBoardSchema);

// Watches for a ticket opened by an applicant who was sent to ticket flow
const appTicketWatchSchema = new mongoose.Schema({
    userId:        String,   // applicant's Discord user ID
    submissionId:  String,   // AppSubmission _id (string)
    formId:        String,
    formName:      String,
    logChannelId:  String,   // where to post the update
    logMessageId:  String,   // the original submission log message ID (for jump link)
    staffId:       String,   // who clicked "Send to Ticket"
    expiresAt:     Date,     // now + 48h
    triggered:     { type: Boolean, default: false }  // true once a ticket is linked
}, { versionKey: false });

const giveawaySchema = new mongoose.Schema({
    giveawayId: { type: String, required: true, unique: true },
    status: { type: String, default: 'active' }, // 'active' | 'ended'
    config: {
        prize: String,
        description: String,
        winnersCount: Number,
        requiredMessages: Number,
        weighted: Boolean,
        channelId: String,
        messageId: String,
        guildName: String,
        guildId: String,
        hostId: String,
        endAt: Date
    },
    // Array of { userId, msgCount } — updated as people enter/chat
    participants: [{ userId: String, msgCount: { type: Number, default: 0 } }],
    endAt: Date,
    createdAt: Date,
    endedAt: Date,
    winners: [String],
    qualifiedCount: Number,
    rerolledBy: String,
    rerolledAt: Date,
    recountedAt: Date   // set by /giveaway recount (server-wide message recount)
}, { versionKey: false });

const messageLogSchema = new mongoose.Schema({
    userId: String,
    userTag: String,
    guildId: String,
    weeklyCount: { type: Number, default: 0 },
    lastWeekCount: { type: Number, default: 0 },
    prevWeekCount: { type: Number, default: 0 },   // the week before lastWeekCount (for the Sunday report)
    allTimeCount: { type: Number, default: 0 },
    lastActiveAt: Date,
    weekStartDate: Date
}, { versionKey: false });

const weeklyStatsSchema = new mongoose.Schema({
    _id: { type: String, default: 'singleton' },
    weeklyDiscordJoins: { type: Number, default: 0 },
    weeklyDiscordLeaves: { type: Number, default: 0 },
    lastWeekDiscordJoins: { type: Number, default: 0 },
    lastWeekDiscordLeaves: { type: Number, default: 0 },
    weeklyTotalMessages: { type: Number, default: 0 },
    lastWeekTotalMessages: { type: Number, default: 0 },
    lastWeekRobloxCount: { type: Number, default: 3947 },
    weekStartRobloxCount: { type: Number, default: 3947 },
    updatedAt: { type: Date, default: Date.now }
}, { versionKey: false });

// Persists auto-created channel IDs per department so they aren't recreated on restart
const deptConfigCacheSchema = new mongoose.Schema({
    _id: String,          // department key e.g. "Kavià Café"
    resignLogChannelId: String
}, { versionKey: false });
const DeptConfigCache = mongoose.model('DeptConfigCache', deptConfigCacheSchema);

const resignSchema = new mongoose.Schema({
    userId: String,
    userTag: String,
    department: String,
    resignedBy: String,       // staff member who logged it
    resignedByTag: String,
    reason: String,
    lastDay: String,
    logChannelId: String,
    logMessageId: String,
    createdAt: Date
}, { versionKey: false });
const Resignation = mongoose.model('Resignation', resignSchema);

const StaffRecord = mongoose.model('StaffRecord', staffSchema);
const Reminder = mongoose.model('Reminder', reminderSchema);
const Session = mongoose.model('Session', sessionSchema);
const LOA = mongoose.model('LOA', loaSchema);
const CompletedTrainings = mongoose.model('CompletedTrainings', completedTrainingsSchema);
const Ticket = mongoose.model('Ticket', ticketSchema);
const Review = mongoose.model('Review', reviewSchema);
const TicketPanel = mongoose.model('TicketPanel', ticketPanelSchema);
// The hourly "🎫 Tickets needing attention" board (one per server, in its ticket log channel)
const ticketBoardSchema = new mongoose.Schema({ serverId: { type: String, unique: true }, channelId: String, messageId: String, lastPingAt: Date }, { versionKey: false });
const TicketBoard = mongoose.models.TicketBoard || mongoose.model('TicketBoard', ticketBoardSchema);
const Birthday = mongoose.model('Birthday', birthdaySchema);
const Checklist = mongoose.model('Checklist', checklistSchema);
const Payment = mongoose.model('Payment', paymentSchema);

const WeeklyStats = mongoose.model('WeeklyStats', weeklyStatsSchema);
const MessageLog = mongoose.model('MessageLog', messageLogSchema);
const AppForm = mongoose.model('AppForm', appFormSchema);
const AppSubmission = mongoose.model('AppSubmission', appSubmissionSchema);
const AppStatusBoard = mongoose.model('AppStatusBoard', appStatusBoardSchema);
const AppTicketWatch = mongoose.model('AppTicketWatch', appTicketWatchSchema);
const Giveaway = mongoose.model('Giveaway', giveawaySchema);

// Persists the weekly session schedule post message ID so restarts don't re-post
const schedulePostSchema = new mongoose.Schema({
    _id:       { type: String, default: 'singleton' },
    weekStart: String,   // 'YYYY-MM-DD' — which week this message belongs to
    messageId: String,   // Discord message ID of the schedule post
    channelId: String,
    updatedAt: Date
}, { versionKey: false });
const SchedulePost = mongoose.model('SchedulePost', schedulePostSchema);

// ── Session reminders (Remind Me button on the info panel) ───────────────────
const sessionReminderSchema = new mongoose.Schema({
    userId:    String,   // Discord user ID who requested the reminder
    sessionId: String,   // Session _id
    when:      String,   // '24h' | '12h' | 'ontime'
    how:       String,   // 'dm' | 'channel'
    fireAt:    Date,     // exact timestamp to fire
    fired:     { type: Boolean, default: false },
    createdAt: { type: Date, default: Date.now }
}, { versionKey: false });
const SessionReminder = mongoose.model('SessionReminder', sessionReminderSchema);

// ── Application DM session (persist across bot restarts) ─────────────────────
const appDMSessionSchema = new mongoose.Schema({
    _id:           String,   // applicant userId
    formId:        String,
    formName:      String,
    answers:       [String],
    questionIndex: { type: Number, default: 0 },
    isResubmit:    { type: Boolean, default: false },
    questions:     [String],
    state:         { type: String, default: 'intro' },  // 'intro' | 'active' | 'roblox' | 'review'
    roblox:        mongoose.Schema.Types.Mixed,          // their confirmed Roblox account + group check
    timings:       [Number],                             // ms each typed answer took (for the 🤖 AI check)
    updatedAt:     { type: Date, default: Date.now }
}, { versionKey: false });
const AppDMSession = mongoose.model('AppDMSession', appDMSessionSchema);

// ── Training progress (persist across bot restarts) ───────────────────────────
const trainingProgressSchema = new mongoose.Schema({
    _id:                 String,   // trainee userId
    staffId:             String,
    staffTag:            String,
    department:          String,
    training:            String,
    section:             { type: Number, default: 0 },
    phase:               { type: String, default: 'sections' },
    score:               { type: Number, default: 0 },
    quizIndex:           { type: Number, default: 0 },
    locked:              { type: Boolean, default: false },
    awaitingAgeVerif:    { type: Boolean, default: false },
    ageVerifLogMessageId: String,
    ageVerifLogChannelId: String,
    startedAt:           { type: Date, default: Date.now },
    updatedAt:           { type: Date, default: Date.now }
}, { versionKey: false });
const TrainingProgress = mongoose.model('TrainingProgress', trainingProgressSchema);

// ── Roblox account link ───────────────────────────────────────────────────────
const robloxLinkSchema = new mongoose.Schema({
    discordId:      { type: String, required: true, unique: true },
    robloxUserId:   { type: String, required: true },
    robloxUsername: { type: String, required: true },
    linkedAt:       { type: Date, default: Date.now },
});
const RobloxLink = mongoose.model('RobloxLink', robloxLinkSchema);

// ── Verification system ───────────────────────────────────────────────────────
const verifyConfigSchema = new mongoose.Schema({
    guildId:         { type: String, required: true, unique: true },
    guildName:       String,
    method:          { type: String, enum: ['button', 'slash', 'dm', 'format'], default: 'button' },
    roleIds:         [String],                   // roles assigned on verify
    channelId:       String,                     // where verify embed is posted
    embedDescription: String,                    // custom embed text
    // approval flow (dm / format methods)
    approvalRoleId:  String,
    reviewChannelId: String,
    logChannelId:    String,
    // dm-questions method
    dmQuestions:     [String],
    // format method
    formatStrict:    { type: Boolean, default: false },
    formatFields:    [String],
    // rank categories (optional)
    rankCategories:  [{ name: String, roleId: String, approverRoleId: String, // legacy single approver
        approverRoleIds: [String], pingRoleIds: [String], pingNone: Boolean, reviewChannelId: String }], // per-department: who accepts, who's pinged, where requests go
    // notify role pinged in review channel when someone verifies (optional)
    notifyRoleId:    String,
    panelMessageId:  String,                    // the posted panel (refreshed when departments change)
    updatedAt:       Date
}, { versionKey: false });
const VerifyConfig = mongoose.model('VerifyConfig', verifyConfigSchema);

// Tracks pending verification requests (dm / format methods awaiting staff approval)
const verifyRequestSchema = new mongoose.Schema({
    guildId:         String,
    userId:          String,
    userTag:         String,
    answers:         [String],
    rankName:        String,   // selected rank label (if rankCategories used)
    rankRoleId:      String,   // selected rank role ID  (if rankCategories used)
    status:          { type: String, default: 'pending' }, // pending | approved | denied
    handledBy:       String,
    handledByTag:    String,
    handledAt:       Date,
    denyReason:      String,
    reviewChannelId: String,
    logChannelId:    String,
    createdAt:       Date
}, { versionKey: false });
const VerifyRequest = mongoose.model('VerifyRequest', verifyRequestSchema);

// Tracks whether the one-time setup ping has been sent per server
const verifySetupPingSchema = new mongoose.Schema({
    guildId: { type: String, required: true, unique: true },
    sentAt:  Date
}, { versionKey: false });
const VerifySetupPing = mongoose.model('VerifySetupPing', verifySetupPingSchema);

// ── Staff session pay (/pay-calculate) ─────────────────────────────────────────
// The current pay review — kept in MongoDB so a bot restart doesn't wipe it
const paySessionSchema = new mongoose.Schema({
    key:       { type: String, required: true, unique: true }, // always 'current'
    initiator: { type: String, default: null },
    period:    { type: Object, default: null },  // { name, start, end }
    records:   { type: Object, default: {} },    // userId → pay record
    pending:   { type: Object, default: {} },    // userId → { reviewChannelId, reviewMessageId }
    updatedAt: { type: Date, default: Date.now }
}, { minimize: false });
const PaySession = mongoose.models.PaySession || mongoose.model('PaySession', paySessionSchema);

// Roblox usernames remembered between pay months
const staffRobloxUsernameSchema = new mongoose.Schema({
    userId:         { type: String, required: true, unique: true },
    robloxUsername: { type: String, required: true },
    robloxUserId:   { type: Number, default: null },
    updatedAt:      { type: Date, default: Date.now }
});
const StaffRobloxUsername = mongoose.models.StaffRobloxUsername || mongoose.model('StaffRobloxUsername', staffRobloxUsernameSchema);

// Pay follow-ups: 'group_wait' (14-day Roblox group rule) and 'username' (waiting on a username)
const payFollowUpSchema = new mongoose.Schema({
    kind:        { type: String, enum: ['group_wait', 'username'], required: true },
    memberId:    { type: String, required: true },
    requesterId: { type: String, required: true },
    amount:      { type: Number, default: null },
    dueAt:       { type: Date, default: null },
    done:        { type: Boolean, default: false },
    createdAt:   { type: Date, default: Date.now }
});
const PayFollowUp = mongoose.models.PayFollowUp || mongoose.model('PayFollowUp', payFollowUpSchema);

// Pay settings (the auto-created review channel)
const payConfigSchema = new mongoose.Schema({
    key:             { type: String, required: true, unique: true }, // 'staffpay'
    reviewChannelId: { type: String, default: null },
    lastRunMonth:    { type: String, default: null }, // last full month reviewed, e.g. 'December 2026'
    lastAutoAttempt: { type: String, default: null }  // last month the 1st-of-month auto-run tried
});
const PayConfig = mongoose.models.PayConfig || mongoose.model('PayConfig', payConfigSchema);

module.exports = { connectDB, StaffRecord, Reminder, Session, LOA, CompletedTrainings, Ticket, Review, TicketPanel, Birthday, Checklist, Payment, MessageLog, WeeklyStats, AppForm, AppSubmission, AppStatusBoard, AppTicketWatch, Giveaway, DeptConfigCache, Resignation, SchedulePost, RobloxLink, SessionReminder, TrainingProgress, AppDMSession, VerifyConfig, VerifyRequest, VerifySetupPing, PaySession, StaffRobloxUsername, PayFollowUp, PayConfig, AppQueueBoard, TicketBoard };