const {
    SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder, ButtonBuilder, ButtonStyle,
    ApplicationCommandOptionType: T,
} = require('discord.js');

// ─────────────────────────────────────────────────────────────────────────────
// /help — interactive command guide for staff.
// The command list is read live from Discord, so new commands show up on their
// own. To place a new command in a category, add its name to CATEGORIES below;
// anything not listed still appears under "Other".
// ─────────────────────────────────────────────────────────────────────────────

const CATEGORIES = [
    { key: 'discipline', emoji: '⚖️', name: 'Discipline & HR', blurb: 'Strikes, terminations, notes and staff records',
      cmds: ['staffinfo', 'viewdiscipline', 'warn', 'strike', 'terminate', 'blacklist', 'removediscipline', 'notes', 'promotion', 'demotion', 'resign', 'escalate', 'incidentreport', 'revertabuse', 'auditalts', 'hrdcheck', 'modcheck'] },
    { key: 'roblox', emoji: '🎮', name: 'Roblox Group', blurb: 'Ranking, lookups and account linking',
      cmds: ['changerank', 'grouppromote', 'groupdemote', 'rankterminate', 'lookuproblox', 'linkroblox', 'verify'] },
    { key: 'sessions', emoji: '☕', name: 'Sessions & Shifts', blurb: 'Hosting, recaps and session history',
      cmds: ['sessionrecap', 'sessionhistory', 'weeklystats', 'pay-calculate'] },
    { key: 'training', emoji: '🎓', name: 'Training', blurb: 'Training sessions and onboarding',
      cmds: ['starttraining', 'endtraining', 'trainingrequest', 'trainingstatus', 'botonboarding'] },
    { key: 'loa', emoji: '🌴', name: 'Leave of Absence', blurb: 'Requesting and managing LOAs',
      cmds: ['loa', 'loalist', 'loasetup'] },
    { key: 'tickets', emoji: '🎫', name: 'Tickets & Applications', blurb: 'Support tickets, applications and reviews',
      cmds: ['ticketsetup', 'ticketstats', 'mytickets', 'showtranscripts', 'appbuilder', 'reviews', 'trollreview'] },
    { key: 'utility', emoji: '🛠️', name: 'Utility', blurb: 'Reminders, DMs, giveaways and setup',
      cmds: ['remind', 'dm', 'birthday', 'checklist', 'giveaway', 'payment', 'status', 'setup', 'ping', 'help'] },
];
const OTHER = { key: 'other', emoji: '📦', name: 'Other', blurb: 'Everything else' };
const COLOR = 0x9B59B6;

const TYPE_NAMES = {
    [T.String]: 'text', [T.Integer]: 'whole number', [T.Number]: 'number', [T.Boolean]: 'true/false',
    [T.User]: 'user', [T.Channel]: 'channel', [T.Role]: 'role', [T.Mentionable]: 'user or role', [T.Attachment]: 'file',
};

// ─────────────────────────────────────────────────────────────────────────────
// 🧪 PRACTICE QUIZ — real situations, A/B/C/D answers, nothing is run or saved.
// The FIRST option in each list is the correct one (answers are shuffled when
// shown). `cmds` links a scenario to commands so "Practice /strike" only asks
// about /strike. Add new scenarios to the end of this list.
// ─────────────────────────────────────────────────────────────────────────────
const SCENARIOS = [
    { cmds: ['strike'],
      q: 'A Barista was rude to a customer again after already being warned. HR decided it deserves a strike on their record. Which command?',
      options: ['/strike', '/notes', '/blacklist', '/escalate'],
      explain: '`/strike` saves a strike to their staff record, DMs them the reason, and posts a 🛑 Staff Strike Issued log. `/notes` is for internal notes with no punishment.' },
    { cmds: ['warn'],
      q: 'A staff member was late to their shift for the first time. It should go on their record, but it isn\'t bad enough for a strike. Which command?',
      options: ['/warn', '/strike', '/terminate', '/escalate'],
      explain: '`/warn` gives an official warning: it DMs them, logs it and shows in `/viewdiscipline`. After 3 active warnings, leadership gets a 🛑 Strike them button — the bot never strikes on its own.' },
    { cmds: ['notes'],
      q: 'You coached a staff member about their tone. It\'s not a punishment, but HR should know about it later. Which command?',
      options: ['/notes action:Add', '/strike', '/removediscipline', '/remind'],
      explain: '`/notes` adds a private internal note to their record. It shows on `/staffinfo` but the staff member is not DMed and it isn\'t discipline.' },
    { cmds: ['staffinfo', 'viewdiscipline'],
      q: 'You need to see everything on a staff member\'s record: strikes, terminations, blacklists AND notes. Which command?',
      options: ['/staffinfo', '/viewdiscipline', '/lookuproblox', '/sessionhistory'],
      explain: '`/staffinfo` shows the full summary including notes. `/viewdiscipline` only shows strikes, terminations and blacklists.' },
    { cmds: ['staffinfo', 'viewdiscipline'],
      q: 'An ex-staff member left the Discord server, and they don\'t show up when you type their name in /staffinfo. What do you do?',
      options: ['Paste their Discord user ID into the user box', 'Nothing, their record was deleted', 'Use /lookuproblox instead', 'Ask them to rejoin first'],
      explain: 'Records are never deleted. Turn on Developer Mode, right-click their name on an old message or log → **Copy User ID**, and paste it into the `user` box.' },
    { cmds: ['removediscipline'],
      q: 'A strike was given by mistake. In /removediscipline, what goes in the `number` box?',
      options: ['Its number in their ACTIVE strikes list', 'Leave it blank, it removes the latest', 'The message ID of the strike log', 'Their total number of strikes ever'],
      explain: 'For strikes, `number` is required and counts only **active** strikes (check `/staffinfo` or `/viewdiscipline` first). Leaving it blank gives "Invalid strike number".' },
    { cmds: ['removediscipline'],
      q: 'You run /removediscipline with type Termination. Which termination gets removed?',
      options: ['Their most recent termination', 'The one with the number you type', 'All of their terminations', 'The oldest termination'],
      explain: 'For terminations and blacklists the bot always removes the **most recent** one. Only strikes use the `number` box.' },
    { cmds: ['removediscipline', 'staffinfo'],
      q: 'After you remove a strike with /removediscipline, what happens to it?',
      options: ['It stays on their record, marked as a past strike', 'It is deleted forever', 'It turns into a note', 'It is sent to the staff member'],
      explain: 'Nothing is deleted. The strike moves to **Past Strikes** on `/staffinfo`, with who removed it and why, and a ✅ Discipline Removed log is posted.' },
    { cmds: ['grouppromote', 'promotion'],
      q: 'A Barista earned a promotion to the next rank up in the Roblox group. Which command actually changes their Roblox rank?',
      options: ['/grouppromote', '/promotion', '/trainingrequest', '/sessionrecap'],
      explain: '`/grouppromote` moves them **exactly one rank up** in the Roblox group. `/promotion` only sends the congratulations DM and the log. It does not touch Roblox.' },
    { cmds: ['promotion'],
      q: 'What does /promotion do on its own?',
      options: ['DMs them a promotion notice and posts a log', 'Changes their Roblox group rank', 'Gives them new Discord roles automatically', 'Removes their strikes'],
      explain: '`/promotion` sends the 🎉 promotion DM (old rank → new rank) and posts a 🎉 Staff Promotion log. Change the Roblox rank separately with `/grouppromote` or `/changerank`.' },
    { cmds: ['changerank'],
      q: 'Someone needs to go from Trainee straight to Senior Barista, skipping ranks. Which command?',
      options: ['/changerank', '/grouppromote', '/promotion', '/revertabuse'],
      explain: '`/changerank` lets you pick the exact rank from a dropdown. `/grouppromote` can only move someone up one rank at a time.' },
    { cmds: ['grouppromote', 'groupdemote', 'changerank', 'rankterminate'],
      q: 'The `discord_user` box on /grouppromote, /groupdemote, /changerank and /rankterminate is optional. Why fill it in?',
      options: ['So the person gets a DM about it', 'So the change saves to their staff record', 'Without it the rank change fails', 'It pings HR'],
      explain: 'The rank change happens either way, but the bot can only DM the person if you tell it their Discord account.' },
    { cmds: ['rankterminate', 'terminate'],
      q: 'Which command kicks someone out of the dev Roblox group?',
      options: ['/rankterminate', '/terminate', '/blacklist', '/groupdemote'],
      explain: '`/rankterminate` removes them from the **dev** Roblox group. `/terminate` records the termination and DMs them but doesn\'t change any Roblox group.' },
    { cmds: ['terminate'],
      q: 'You run /terminate on a staff member. What does it do?',
      options: ['Saves it to their record, DMs them, posts a log', 'Kicks them from the Roblox group', 'Bans them from the Discord server', 'Removes all their Discord roles'],
      explain: '`/terminate` adds a termination to their staff record, DMs them a Termination Notice with how to appeal, and posts a ⚡ Staff Terminated log. Roles and Roblox ranks are handled separately.' },
    { cmds: ['blacklist'],
      q: 'Someone did something serious enough that they should never be hired as staff again. Which command records that?',
      options: ['/blacklist', '/strike', '/notes', '/terminate'],
      explain: '`/blacklist` saves a blacklist to their record, DMs them and posts a ⛔ Staff Blacklisted log. It shows on `/staffinfo` if they ever reapply.' },
    { cmds: ['strike', 'terminate', 'blacklist'],
      q: 'The `proof` box on /strike, /terminate and /blacklist is optional. Should you fill it in?',
      options: ['Yes, add a screenshot link if you have one', 'No, it is only for owners', 'Only if they ask for it', 'No, it slows the command down'],
      explain: 'Proof is saved with the record. It makes appeals and future reviews much easier when someone looks back months later.' },
    { cmds: ['demotion', 'groupdemote'],
      q: 'A staff member is being demoted. Which command changes their actual Roblox group rank?',
      options: ['/groupdemote', '/demotion', '/removediscipline', '/strike'],
      explain: '`/groupdemote` moves them **one rank down** in the Roblox group. `/demotion` sends the DM and log only.' },
    { cmds: ['loa'],
      q: 'You are going on vacation for two weeks. Which command, and what format is the return date?',
      options: ['/loa with return date DD/MM/YY', '/loa with return date MM/DD/YYYY', '/resign with your last day', '/remind with days:14'],
      explain: '`/loa` asks for `return_date` as **DD/MM/YY** (e.g. 25/12/26). Your request goes to the LOA channel for HR to approve, deny or ask for more info.' },
    { cmds: ['loa'],
      q: 'Your LOA ends and the bot DMs you a return reminder. What happens if you ignore it for 24 hours?',
      options: ['Your LOA closes automatically and LOA roles are removed', 'Your LOA is extended a week', 'You get a strike', 'Nothing happens'],
      explain: 'If you don\'t respond within 24 hours the LOA closes automatically and the roles are removed, and a log is posted saying you didn\'t respond.' },
    { cmds: ['resign'],
      q: 'A staff member tells you they are quitting. Which command logs it?',
      options: ['/resign', '/terminate', '/loa', '/notes'],
      explain: '`/resign` logs the resignation with their reason and last day in your department\'s resignation log channel.' },
    { cmds: ['incidentreport'],
      q: 'A player was exploiting in-game. You have screenshots and witnesses, and SHR should have a history for blacklist reviews. Which command?',
      options: ['/incidentreport', '/strike', '/escalate', '/auditalts'],
      explain: '`/incidentreport` files a 📋 report with their Roblox username, what happened, witnesses and proof in the incident log that SHR reviews.' },
    { cmds: ['escalate'],
      q: 'A situation is above your authority and needs SHR or Presidential leadership now. Which command?',
      options: ['/escalate', '/incidentreport', '/dm', '/remind'],
      explain: '`/escalate` sends your details straight to SHR or Presidential leadership. Pick which one in `escalate_to`.' },
    { cmds: ['revertabuse'],
      q: 'Someone abused ranking permissions and changed a lot of ranks in the last few hours. Which command undoes it?',
      options: ['/revertabuse', '/groupdemote on each person', '/removediscipline', '/changerank'],
      explain: '`/revertabuse` reverts **all** rank changes made in the past 24 hours in one go.' },
    { cmds: ['lookuproblox'],
      q: 'You want to check a Roblox user\'s info and their current rank in the group. Which command?',
      options: ['/lookuproblox', '/staffinfo', '/linkroblox', '/verify'],
      explain: '`/lookuproblox` shows a Roblox user\'s info and group rank. `/staffinfo` is for Discord staff records.' },
    { cmds: ['help'],
      q: 'You forgot which boxes /grouppromote needs. What\'s the fastest way to check?',
      options: ['/help command:grouppromote', 'Run it and see what errors', 'Ask in general chat', '/ping'],
      explain: '`/help command:<name>` shows every option, which ones are required, and an example.' },

    // ── Hosting sessions (done with the schedule post buttons, not a command) ──
    { cmds: ['hosting'],
      q: 'You want to host a shift on Friday. How do you sign up?',
      options: ['Click Friday on the 📅 Weekly Session Schedule post', '/sessionrecap', '/trainingrequest', 'Ask HR to add you'],
      explain: 'Sessions are claimed from the **📅 Weekly Session Schedule** post: click the day, then pick a time, shift type, co-host and reminder. HR then approves it.' },
    { cmds: ['hosting'],
      q: 'The bot DMs you "⏰ Session Starting Soon!" 10 minutes before your shift. What do you do?',
      options: ['Press "Yes, I am still hosting" within 8 minutes', 'Nothing, it starts on its own', 'Reply to the DM with "yes"', 'Run /sessionrecap'],
      explain: 'You must press **✅ Yes, I am still hosting** within **8 minutes**. If you don\'t respond, the session is auto-cancelled and logged as a no-show.' },
    { cmds: ['hosting'],
      q: 'Something came up and you can\'t host your session tomorrow. What\'s the right move?',
      options: ['Cancel it from "📋 Manage My Sessions" on the schedule post', 'Just don\'t show up', 'Submit an /loa', 'Wait for the 10-minute DM and ignore it'],
      explain: '**📋 Manage My Sessions** on the schedule post lists your sessions with a Cancel button for each. Cancelling early frees the slot for someone else. A no-show gets logged.' },
    { cmds: ['hosting'],
      q: 'How many sessions can you claim in one week?',
      options: ['Up to 7 (aim for at least 2)', 'Exactly 2', 'Up to 3', 'Unlimited'],
      explain: 'You can claim up to **7** per week. **2** is the weekly quota. The schedule resets every **Sunday at 11 PM EST**.' },
    { cmds: ['hosting'],
      q: 'While claiming a slot you want a co-host. How do you add them?',
      options: ['Press "➕ Add a Co-Host" and paste their Discord user ID', 'Type @their name in the time box', 'They claim the same slot themselves', '/dm them the time'],
      explain: '**➕ Add a Co-Host** asks for their Discord **user ID** (right-click them → Copy User ID). Choose **No Co-Host** if you\'re hosting alone.' },
    { cmds: ['hosting'],
      q: 'You finished hosting, and the bot DMs "🏁 Is your session finished?". What should you press?',
      options: ['✅ Yes, session is finished', 'Nothing, just ignore it', '❌ No, still going', 'Run /sessionrecap'],
      explain: '**✅ Yes** takes the session post down right away. If you ignore it, the post stays up until it\'s removed automatically 2.5 hours after it went up.' },

    // ── Session pay ──
    { cmds: ['pay', 'pay-calculate'],
      q: 'You hosted 4 sessions this month and had 1 no-show. How much session pay do you get?',
      options: ['10 R$', '20 R$', '15 R$', '0 R$'],
      explain: '4 hosted × **5 R$** = 20 R$, minus **10 R$** for the no-show = **10 R$**.' },
    { cmds: ['pay', 'hosting'],
      q: 'What counts as a no-show (−10 R$)?',
      options: ['Not pressing "Yes, I am still hosting" in time, so it auto-cancels', 'Cancelling from Manage My Sessions the day before', 'Having no co-host', 'Ending the session early'],
      explain: 'A no-show is when you don\'t confirm within 8 minutes of the 10-minute reminder. Cancelling ahead of time from **📋 Manage My Sessions** costs nothing.' },
    { cmds: ['pay'],
      q: 'You co-hosted 3 sessions this month but didn\'t host any. How much session pay do you get?',
      options: ['0 R$', '15 R$', '7 R$', '5 R$'],
      explain: 'Only the **host** is paid for a session — co-hosting doesn\'t earn session pay.' },

    // ── LOA ──
    { cmds: ['loaquota', 'loa'],
      q: 'You were on an approved LOA for half the week and only hosted 1 session. What happens with the weekly minimum?',
      options: ['You\'re exempt — listed under "On LOA" in the recap', 'You get a strike', 'It counts as a no-show', 'Your LOA is cancelled'],
      explain: 'Being on an **approved LOA** for any part of the week exempts you from that week\'s minimum. The recap lists you under **🏖️ On LOA**.' },
    { cmds: ['loaquota', 'loa'],
      q: 'Your LOA request is still pending. Are you exempt from this week\'s session minimum?',
      options: ['No — only approved LOAs count', 'Yes, as soon as you submit /loa', 'Only if you tell HR', 'Yes, pending counts as half'],
      explain: 'Only an **approved** LOA exempts you. Pending or denied ones don\'t.' },

    // ── Application messages ──
    { cmds: ['appmessages', 'appbuilder'],
      q: 'You want to change the message applicants get when they\'re declined for an application. What do you use?',
      options: ['/appbuilder messages', '/appbuilder send', '/dm', '/notes'],
      explain: '`/appbuilder messages` opens a panel to add or edit the **Accepted**, **Declined** and **Pending** messages and their links for that form.' },
    { cmds: ['appmessages', 'appbuilder'],
      q: 'In a decline message, how do you mark where the applicant\'s name and the reason go?',
      options: ['Write @user and Reason: — the bot fills them in', 'You have to type their name each time', 'Use {applicant} and {why}', 'You can\'t include the reason'],
      explain: 'Just write normally: `@user` becomes a ping of the applicant and `Reason:` gets the reason you type when you press **❌ Decline**.' },
];

// Guides for things staff do with buttons instead of slash commands.
// Each one appears in its category's menu like a command.
const SCHEDULE_CHANNEL_ID = '1493737208597971045';
const GUIDES = [
    { key: 'hosting', category: 'sessions', emoji: '📖', label: 'How to host a session',
      description: 'Claim a slot, get approved, go live',
      aliases: ['host', 'hosting', 'session', 'sessions', 'schedule', 'shift', 'claim'],
      embed: () => new EmbedBuilder()
          .setTitle('📖 How to host a session')
          .setColor(COLOR)
          .setDescription(`Sessions aren't started with a command. Everything happens on the **📅 Weekly Session Schedule** post in <#${SCHEDULE_CHANNEL_ID}>.`)
          .addFields(
              { name: '1️⃣ Claim a slot', value: 'Click a **day button** on the schedule post. Grey days can no longer be claimed. You can claim up to **7** sessions a week; the quota is **2**. First come, first served.' },
              { name: '2️⃣ Fill in the details', value: '• **Time:** pick a slot (shown in EST, CET and PT)\n• **Shift type:** Regular Shift or Recruitment Shift\n• **Co-host:** ➕ Add a Co-Host (paste their Discord user ID) or No Co-Host\n• **Reminder:** 24 hrs before, 12 hrs before, or 10 min only' },
              { name: '3️⃣ Wait for approval', value: 'HR gets your request. You\'ll get a DM when it\'s **accepted** (with your weekly quota bar) or **declined** (with the reason).' },
              { name: '4️⃣ Confirm 10 minutes before', value: 'The bot DMs you **⏰ Session Starting Soon!** Press **✅ Yes, I am still hosting** within **8 minutes**, or the session is auto-cancelled and logged as a no-show.' },
              { name: '5️⃣ Go live', value: 'At start time the bot posts the announcement with the banner and pings **Sessions Ping**. Head in-game and host!' },
              { name: '6️⃣ Finish', value: '25 minutes in, the bot DMs you **🏁 Is your session finished?** Press **✅ Yes** when you\'re done and the post comes down. **❌ No, still going** keeps it up and asks again later. If you don\'t answer, the post is removed automatically **2.5 hours** after it went up.' },
              { name: '📋 Need to change something?', value: 'Press **📋 Manage My Sessions** on the schedule post to see your sessions, cancel one, or claim another. The schedule resets every **Sunday at 11 PM EST**.' },
          )
          .setFooter({ text: '☕ Sessions & Shifts • Only you can see this' }) },
    { key: 'pay', category: 'sessions', emoji: '💰', label: 'How session pay works',
      description: 'What you earn per session and how no-shows count',
      aliases: ['pay', 'payment', 'robux', 'paid', 'salary', 'money'],
      embed: () => new EmbedBuilder()
          .setTitle('💰 How session pay works')
          .setColor(COLOR)
          .setDescription('Staff are paid monthly in Robux for the sessions they **host**.')
          .addFields(
              { name: '✅ +5 R$ per session hosted', value: 'Every session you host that goes live counts. Co-hosting doesn\'t earn pay.' },
              { name: '🚨 −10 R$ per no-show', value: 'A **no-show** is when you don\'t press **✅ Yes, I am still hosting** within 8 minutes of the 10-minute reminder, so the session is auto-cancelled. Pay never goes below 0 for the month.' },
              { name: '🗓️ Cancelling early is free', value: 'Can\'t make it? Cancel from **📋 Manage My Sessions** on the schedule post ahead of time — no deduction.' },
              { name: '📊 Track your earnings', value: 'The weekly host recap shows what you earned that week and your total so far this month.' },
              { name: '💸 Getting paid', value: 'On the **1st of each month** leadership reviews everyone\'s pay. You\'ll get a DM with your breakdown, then another when it\'s sent. The bot asks once for your **Roblox username** (skipped if you used `/linkroblox`). You must be in the **Kavià Café** Roblox group, and Roblox requires **14 days** in the group before a payout.' },
          )
          .setFooter({ text: '☕ Sessions & Shifts • Only you can see this' }) },
    { key: 'loaquota', category: 'loa', emoji: '🏖️', label: 'LOA and the session minimum',
      description: 'Being on LOA excuses you from the weekly minimum',
      aliases: ['loa quota', 'exempt', 'excused'],
      embed: () => new EmbedBuilder()
          .setTitle('🏖️ LOA and the session minimum')
          .setColor(COLOR)
          .setDescription('If you\'re on an **approved LOA** for any part of a week, you\'re **exempt from that week\'s session minimum**.')
          .addFields(
              { name: 'In the weekly recap', value: 'You\'re listed under **🏖️ On LOA — exempt from the minimum** with your LOA dates, instead of under "didn\'t meet the minimum".' },
              { name: 'What still counts', value: 'Sessions you host while on LOA still count (and still pay). A **no-show** still shows in the no-show list, so cancel ahead of time if you can\'t host.' },
              { name: 'What doesn\'t count', value: 'A **pending** or **denied** LOA doesn\'t exempt you. Use `/loa` and wait for approval.' },
          )
          .setFooter({ text: '🌴 Leave of Absence • Only you can see this' }) },
    { key: 'appmessages', category: 'tickets', emoji: '📨', label: 'Accept / decline messages',
      description: 'Set what applicants see when accepted or declined',
      aliases: ['app messages', 'decline message', 'accept message', 'application message'],
      embed: () => new EmbedBuilder()
          .setTitle('📨 Application accept / decline messages')
          .setColor(COLOR)
          .setDescription('Each application form can have its own **Accepted**, **Declined** and **Pending** message, with link buttons. They\'re posted in the applicant\'s **ticket** (or their DMs if they have no ticket).')
          .addFields(
              { name: 'Set them up', value: 'Run `/appbuilder messages form_search:<form>`. Press **➕ Add** (or **✏️ Edit**) for each message, and use **🔗 Links** to add server invites or other links one at a time. **👁️ Preview** shows exactly what applicants see.' },
              { name: 'Just write normally', value: 'Type `@user` where their name goes, `Reason:` where the decline reason goes, `[group name]` for their group, and `user` / `rank` under "Regards," for your name and rank. The bot fills them in.' },
              { name: 'Prefer writing in a channel?', value: 'Write the message like a normal Discord message (links included), then **right-click it → Apps → Use as App Message**.' },
              { name: 'When reviewing', value: '**✅ Pass** and **❌ Decline** open with the saved message already filled in — edit it for that applicant if needed, then submit.' },
          )
          .setFooter({ text: '🎫 Tickets & Applications • Only you can see this' }) },
];
const guidesIn = key => GUIDES.filter(g => g.category === key);

const LETTERS = ['A', 'B', 'C', 'D'];
const QUIZ_LENGTH = 5;
const shuffle = arr => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const scenariosFor = names => (names ? SCENARIOS.filter(s => s.cmds.some(c => names.includes(c))) : SCENARIOS);

function startQuiz(names, label) {
    const pool = shuffle(scenariosFor(names)).slice(0, QUIZ_LENGTH).map(s => {
        const order = shuffle(s.options.map((text, idx) => ({ text, correct: idx === 0 })));
        return { ...s, shown: order, answer: order.findIndex(o => o.correct) };
    });
    return { label, pool, idx: 0, score: 0, missed: [], answered: null };
}

function quizQuestionView(quiz) {
    const s = quiz.pool[quiz.idx];
    const done = quiz.answered !== null;
    const right = done && quiz.answered === s.answer;
    const e = new EmbedBuilder()
        .setTitle(`🧪 Practice — Question ${quiz.idx + 1} of ${quiz.pool.length}`)
        .setColor(!done ? COLOR : right ? 0x2ECC71 : 0xE74C3C)
        .setDescription(`**${s.q}**\n\n${s.shown.map((o, i) => `**${LETTERS[i]})** ${o.text}`).join('\n')}`)
        .setFooter({ text: `${quiz.label} • Practice only: nothing is run or saved • Only you can see this` });
    if (done) {
        e.addFields({ name: right ? '✅ Correct!' : `❌ Not quite. The answer is ${LETTERS[s.answer]}`, value: s.explain });
    }
    const answers = new ActionRowBuilder().addComponents(s.shown.map((o, i) => new ButtonBuilder()
        .setCustomId(`help_qa_${i}`)
        .setLabel(LETTERS[i])
        .setDisabled(done)
        .setStyle(!done ? ButtonStyle.Primary : i === s.answer ? ButtonStyle.Success : i === quiz.answered ? ButtonStyle.Danger : ButtonStyle.Secondary)));
    const rows = [answers];
    const nav = new ActionRowBuilder();
    if (done) nav.addComponents(new ButtonBuilder().setCustomId('help_qnext').setStyle(ButtonStyle.Primary)
        .setLabel(quiz.idx + 1 < quiz.pool.length ? 'Next ▶' : 'See results 🏁'));
    nav.addComponents(new ButtonBuilder().setCustomId('help_qquit').setLabel('Exit practice').setStyle(ButtonStyle.Secondary));
    rows.push(nav);
    return { embeds: [e], components: rows };
}

function quizResultsView(quiz) {
    const total = quiz.pool.length;
    const pct = quiz.score / total;
    const e = new EmbedBuilder()
        .setTitle(`🏁 Practice complete — ${quiz.score}/${total}`)
        .setColor(pct === 1 ? 0x2ECC71 : pct >= 0.6 ? 0xF1C40F : 0xE74C3C)
        .setDescription(pct === 1 ? 'Perfect score! You know these commands. 🎉'
            : pct >= 0.6 ? 'Nice work. Have a look at the ones you missed below.'
            : 'Worth another go. Read the ones you missed, then try again.')
        .setFooter({ text: `${quiz.label} • Practice only: nothing was run or saved` });
    if (quiz.missed.length) {
        e.addFields({ name: '📌 Review what you missed', value: clip(quiz.missed.map(s => `• ${s.explain}`).join('\n'), 1024) });
    }
    return e;
}

function practiceRow(buttons) {
    const row = new ActionRowBuilder();
    for (const b of buttons) row.addComponents(new ButtonBuilder().setCustomId(b.id).setLabel(b.label).setStyle(b.style ?? ButtonStyle.Success));
    return row;
}

// Load every slash command this server actually has, keyed by name.
async function loadCommands(interaction, client) {
    const map = new Map();
    try {
        const fetched = interaction.guild ? await interaction.guild.commands.fetch() : null;
        if (fetched) for (const c of fetched.values()) map.set(c.name, { name: c.name, description: c.description, options: c.options || [], id: c.id });
    } catch {}
    if (map.size === 0) {
        for (const [name, cmd] of client.commands) {
            const j = cmd.data.toJSON();
            map.set(name, { name, description: j.description, options: j.options || [] });
        }
    }
    return map;
}

function groupCommands(all) {
    const used = new Set();
    const groups = CATEGORIES.map(cat => {
        const list = cat.cmds.filter(n => all.has(n)).map(n => { used.add(n); return all.get(n); });
        return { ...cat, list };
    }).filter(g => g.list.length);
    const rest = [...all.values()].filter(c => !used.has(c.name)).sort((a, b) => a.name.localeCompare(b.name));
    if (rest.length) groups.push({ ...OTHER, list: rest });
    return groups;
}

const mention = c => (c.id ? `</${c.name}:${c.id}>` : `\`/${c.name}\``);
const subMention = (c, sub) => (c.id ? `</${c.name} ${sub}:${c.id}>` : `\`/${c.name} ${sub}\``);
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function overviewEmbed(groups, total) {
    return new EmbedBuilder()
        .setTitle('📖 Kavià Café Staff Bot — Help')
        .setColor(COLOR)
        .setDescription(`There are **${total} commands**, sorted into categories below.\nPick a category from the menu to see its commands, then pick a command for full details.\n\n🧪 **Want to test yourself?** Press **Practice** for a quick quiz on real situations. Nothing is run or saved.`)
        .addFields(groups.map(g => ({
            name: `${g.emoji} ${g.name} (${g.list.length})`,
            value: `${g.blurb}\n${[...guidesIn(g.key).map(x => `${x.emoji} **${x.label}**`), g.list.map(c => `\`/${c.name}\``).join(' ')].join('\n')}`.slice(0, 1024),
        })))
        .setFooter({ text: 'Tip: /help command:<name> jumps to one command, /help command:host shows how to host • Only you can see this' });
}

function categoryEmbed(g) {
    return new EmbedBuilder()
        .setTitle(`${g.emoji} ${g.name}`)
        .setColor(COLOR)
        .setDescription([...guidesIn(g.key).map(x => `${x.emoji} **${x.label}**\n${x.description}. Pick it from the menu below.`), ...g.list.map(c => `${mention(c)}\n${c.description}`)].join('\n\n').slice(0, 4096))
        .setFooter({ text: 'Pick a command below for its options and an example • Only you can see this' });
}

function describeOptions(opts) {
    return opts.map(o => {
        const req = o.required ? '**required**' : '*optional*';
        let line = `• \`${o.name}\` — ${o.description} (${TYPE_NAMES[o.type] || 'value'}, ${req})`;
        if (o.choices?.length) line += `\n  Choices: ${o.choices.map(ch => `\`${ch.name}\``).join(', ')}`;
        return line;
    });
}

function exampleFor(name, opts) {
    const parts = opts.filter(o => o.required).map(o => `${o.name}:${o.choices?.[0]?.name ?? `<${TYPE_NAMES[o.type] || 'value'}>`}`);
    return `/${name}${parts.length ? ' ' + parts.join(' ') : ''}`;
}

function commandEmbed(cmd, group) {
    const e = new EmbedBuilder()
        .setTitle(`/${cmd.name}`)
        .setColor(COLOR)
        .setDescription(`${cmd.description}\n\nRun it: ${mention(cmd)}`)
        .setFooter({ text: `${group ? `${group.emoji} ${group.name}` : 'Command'} • Only you can see this` });

    const opts = cmd.options || [];
    const subs = opts.filter(o => o.type === T.Subcommand || o.type === T.SubcommandGroup);

    if (subs.length) {
        let used = e.data.title.length + e.data.description.length + 80;
        let shown = 0;
        for (const s of subs.slice(0, 20)) {
            const inner = s.type === T.SubcommandGroup
                ? (s.options || []).map(x => `${subMention(cmd, `${s.name} ${x.name}`)} — ${x.description}`)
                : [`${s.description}`, ...describeOptions(s.options || []), `Example: \`${exampleFor(`${cmd.name} ${s.name}`, s.options || [])}\``];
            const field = { name: s.type === T.SubcommandGroup ? `📂 ${s.name}` : `▸ /${cmd.name} ${s.name}`, value: clip(inner.join('\n'), 1024) };
            if (used + field.name.length + field.value.length > 5600) break; // Discord caps an embed at 6000 chars
            used += field.name.length + field.value.length;
            e.addFields(field);
            shown++;
        }
        if (shown < subs.length) e.addFields({ name: '…', value: `Plus ${subs.length - shown} more subcommand(s). Type \`/${cmd.name} \` in chat to see them all.` });
    } else if (opts.length) {
        e.addFields(
            { name: '⚙️ Options', value: clip(describeOptions(opts).join('\n'), 1024) },
            { name: '💡 Example', value: `\`${exampleFor(cmd.name, opts)}\`` },
        );
    } else {
        e.addFields({ name: '⚙️ Options', value: 'None. Just run the command.' });
    }
    return e;
}

function menus(groups, activeKey, activeCmd) {
    const rows = [new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId('help_cat')
            .setPlaceholder('📂 Choose a category')
            .addOptions(
                { label: 'Overview', value: '__overview', emoji: '📖', description: 'All categories at a glance', default: !activeKey },
                ...groups.map(g => ({ label: g.name, value: g.key, emoji: g.emoji, description: clip(g.blurb, 100), default: g.key === activeKey })),
            ),
    )];
    const g = groups.find(x => x.key === activeKey);
    if (g) {
        rows.push(new ActionRowBuilder().addComponents(
            new StringSelectMenuBuilder()
                .setCustomId('help_cmd')
                .setPlaceholder('🔎 Choose a command for details')
                .addOptions([
                    ...guidesIn(g.key).map(x => ({ label: x.label, value: `guide:${x.key}`, emoji: x.emoji, description: clip(x.description, 100), default: `guide:${x.key}` === activeCmd })),
                    ...g.list.map(c => ({ label: `/${c.name}`, value: c.name, description: clip(c.description || '—', 100), default: c.name === activeCmd })),
                ].slice(0, 25)),
        ));
    }
    return rows;
}

// Builds the normal browsing screen (overview, a category, or one command).
function browseView(state, groups, all, findGroup) {
    if (state.guide) {
        const guide = GUIDES.find(x => x.key === state.guide);
        const rows = menus(groups, guide.category, `guide:${guide.key}`);
        if (scenariosFor([guide.key]).length) rows.push(practiceRow([{ id: `help_quiz_cmd_${guide.key}`, label: `🧪 Practice: ${guide.label}` }]));
        return { embeds: [guide.embed()], components: rows };
    }
    if (state.cmd) {
        const cmd = all.get(state.cmd);
        const g = findGroup(cmd.name);
        const rows = menus(groups, g?.key ?? state.key, cmd.name);
        if (scenariosFor([cmd.name]).length) rows.push(practiceRow([{ id: `help_quiz_cmd_${cmd.name}`, label: `🧪 Practice /${cmd.name}` }]));
        return { embeds: [commandEmbed(cmd, g)], components: rows };
    }
    if (state.key) {
        const g = groups.find(x => x.key === state.key);
        const rows = menus(groups, g.key);
        if (scenariosFor([...g.list.map(c => c.name), ...guidesIn(g.key).map(x => x.key)]).length >= 2) rows.push(practiceRow([{ id: `help_quiz_cat_${g.key}`, label: `🧪 Practice ${g.name}` }]));
        return { embeds: [categoryEmbed(g)], components: rows };
    }
    const rows = menus(groups, null);
    rows.push(practiceRow([{ id: 'help_quiz_all', label: `🧪 Practice (${QUIZ_LENGTH} questions)` }]));
    return { embeds: [overviewEmbed(groups, all.size)], components: rows };
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('Show every bot command, what it does and how to use it')
        .addStringOption(o => o.setName('command').setDescription('Jump straight to one command, e.g. staffinfo').setRequired(false)),

    SCENARIOS, // exported so the scenario list can be checked/tested

    async execute(interaction, client) {
        await interaction.deferReply({ ephemeral: true }).catch(() => {});

        const all = await loadCommands(interaction, client);
        const groups = groupCommands(all);
        const findGroup = name => groups.find(g => g.list.some(c => c.name === name));

        const state = { key: null, cmd: null, guide: null }; // where the user is browsing
        let quiz = null;                        // active practice quiz, if any

        const wanted = interaction.options.getString('command')?.toLowerCase().replace(/^\//, '').trim();
        const wantedGuide = wanted && !all.has(wanted) && GUIDES.find(x => x.aliases.includes(wanted));
        if (wantedGuide) {
            state.guide = wantedGuide.key;
            state.key = wantedGuide.category;
        } else if (wanted) {
            const cmd = all.get(wanted)
                || [...all.values()].find(c => c.name.startsWith(wanted))
                || [...all.values()].find(c => c.name.includes(wanted));
            if (!cmd) {
                const close = [...all.keys()].filter(n => n[0] === wanted[0]).slice(0, 8).map(n => `\`/${n}\``).join(' ');
                return interaction.editReply({ content: `❌ No command called \`/${wanted}\`.${close ? `\nDid you mean: ${close}` : ''}\nRun \`/help\` with no options to browse everything.` });
            }
            state.cmd = cmd.name;
            state.key = findGroup(cmd.name)?.key ?? null;
        }

        const message = await interaction.editReply(browseView(state, groups, all, findGroup));

        const collector = message.createMessageComponentCollector({ idle: 15 * 60 * 1000 });
        collector.on('collect', async i => {
            if (!i.customId.startsWith('help_')) return;
            try {
                const id = i.customId;

                // ── Browsing ──
                if (id === 'help_cat') {
                    const v = i.values[0];
                    state.key = v === '__overview' ? null : v;
                    state.cmd = null;
                    state.guide = null;
                    return i.update(browseView(state, groups, all, findGroup));
                }
                if (id === 'help_cmd' && i.values[0].startsWith('guide:')) {
                    state.guide = i.values[0].slice('guide:'.length);
                    state.cmd = null;
                    state.key = GUIDES.find(x => x.key === state.guide)?.category ?? state.key;
                    return i.update(browseView(state, groups, all, findGroup));
                }
                if (id === 'help_cmd') {
                    state.guide = null;
                    state.cmd = i.values[0];
                    state.key = findGroup(state.cmd)?.key ?? state.key;
                    return i.update(browseView(state, groups, all, findGroup));
                }

                // ── Start a practice quiz ──
                if (id.startsWith('help_quiz_')) {
                    if (id === 'help_quiz_all') quiz = startQuiz(null, 'All commands');
                    else if (id.startsWith('help_quiz_cat_')) {
                        const g = groups.find(x => x.key === id.slice('help_quiz_cat_'.length));
                        quiz = startQuiz([...g.list.map(c => c.name), ...guidesIn(g.key).map(x => x.key)], `${g.emoji} ${g.name}`);
                    } else if (id.startsWith('help_quiz_cmd_')) {
                        const name = id.slice('help_quiz_cmd_'.length);
                        const guide = GUIDES.find(x => x.key === name);
                        quiz = startQuiz([name], guide ? `${guide.emoji} ${guide.label}` : `/${name}`);
                    }
                    if (!quiz?.pool.length) { quiz = null; return i.update(browseView(state, groups, all, findGroup)); }
                    quiz.source = id;
                    return i.update(quizQuestionView(quiz));
                }

                // ── During a quiz ──
                if (id.startsWith('help_qa_') && quiz && quiz.answered === null) {
                    quiz.answered = Number(id.slice('help_qa_'.length));
                    const s = quiz.pool[quiz.idx];
                    if (quiz.answered === s.answer) quiz.score++;
                    else quiz.missed.push(s);
                    return i.update(quizQuestionView(quiz));
                }
                if (id === 'help_qnext' && quiz) {
                    quiz.idx++;
                    quiz.answered = null;
                    if (quiz.idx < quiz.pool.length) return i.update(quizQuestionView(quiz));
                    const source = quiz.source;
                    const results = quizResultsView(quiz);
                    quiz = null;
                    return i.update({ embeds: [results], components: [practiceRow([
                        { id: source, label: '🔁 Practice again' },
                        { id: 'help_qquit', label: '📖 Back to help', style: ButtonStyle.Secondary },
                    ])] });
                }
                if (id === 'help_qquit') {
                    quiz = null;
                    return i.update(browseView(state, groups, all, findGroup));
                }
            } catch (err) {
                if (err.code !== 10062 && err.code !== 40060) console.error('[help] menu error:', err);
            }
        });
        collector.on('end', () => {
            interaction.editReply({ components: [] }).catch(() => {});
        });
    },
};
