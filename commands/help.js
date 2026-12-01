const {
    SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder,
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
      cmds: ['staffinfo', 'viewdiscipline', 'strike', 'terminate', 'blacklist', 'removediscipline', 'notes', 'promotion', 'demotion', 'resign', 'escalate', 'incidentreport', 'revertabuse', 'auditalts', 'hrdcheck', 'modcheck'] },
    { key: 'roblox', emoji: '🎮', name: 'Roblox Group', blurb: 'Ranking, lookups and account linking',
      cmds: ['changerank', 'grouppromote', 'groupdemote', 'rankterminate', 'lookuproblox', 'linkroblox', 'verify'] },
    { key: 'sessions', emoji: '☕', name: 'Sessions & Shifts', blurb: 'Hosting, recaps and session history',
      cmds: ['sessionrecap', 'sessionhistory', 'weeklystats'] },
    { key: 'training', emoji: '🎓', name: 'Training', blurb: 'Training sessions and onboarding',
      cmds: ['starttraining', 'endtraining', 'trainingrequest', 'trainingstatus', 'botonboarding'] },
    { key: 'loa', emoji: '🌴', name: 'Leave of Absence', blurb: 'Requesting and managing LOAs',
      cmds: ['loa', 'loalist', 'loasetup'] },
    { key: 'tickets', emoji: '🎫', name: 'Tickets & Applications', blurb: 'Support tickets, applications and reviews',
      cmds: ['ticketsetup', 'ticketstats', 'mytickets', 'showtranscripts', 'application', 'appbuilder', 'reviews', 'trollreview'] },
    { key: 'utility', emoji: '🛠️', name: 'Utility', blurb: 'Reminders, DMs, giveaways and setup',
      cmds: ['remind', 'dm', 'birthday', 'checklist', 'giveaway', 'payment', 'status', 'setup', 'ping', 'help'] },
];
const OTHER = { key: 'other', emoji: '📦', name: 'Other', blurb: 'Everything else' };
const COLOR = 0x9B59B6;

const TYPE_NAMES = {
    [T.String]: 'text', [T.Integer]: 'whole number', [T.Number]: 'number', [T.Boolean]: 'true/false',
    [T.User]: 'user', [T.Channel]: 'channel', [T.Role]: 'role', [T.Mentionable]: 'user or role', [T.Attachment]: 'file',
};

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
        .setDescription(`There are **${total} commands**, sorted into categories below.\nPick a category from the menu to see its commands, then pick a command for full details.`)
        .addFields(groups.map(g => ({
            name: `${g.emoji} ${g.name} (${g.list.length})`,
            value: `${g.blurb}\n${g.list.map(c => `\`/${c.name}\``).join(' ')}`.slice(0, 1024),
        })))
        .setFooter({ text: 'Tip: /help command:<name> jumps straight to one command • Only you can see this' });
}

function categoryEmbed(g) {
    return new EmbedBuilder()
        .setTitle(`${g.emoji} ${g.name}`)
        .setColor(COLOR)
        .setDescription(g.list.map(c => `${mention(c)}\n${c.description}`).join('\n\n').slice(0, 4096))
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
                .addOptions(g.list.slice(0, 25).map(c => ({ label: `/${c.name}`, value: c.name, description: clip(c.description || '—', 100), default: c.name === activeCmd }))),
        ));
    }
    return rows;
}

module.exports = {
    data: new SlashCommandBuilder()
        .setName('help')
        .setDescription('Show every bot command, what it does and how to use it')
        .addStringOption(o => o.setName('command').setDescription('Jump straight to one command, e.g. staffinfo').setRequired(false)),

    async execute(interaction, client) {
        await interaction.deferReply({ ephemeral: true }).catch(() => {});

        const all = await loadCommands(interaction, client);
        const groups = groupCommands(all);
        const findGroup = name => groups.find(g => g.list.some(c => c.name === name));

        let view;
        let activeKey = null;
        const wanted = interaction.options.getString('command')?.toLowerCase().replace(/^\//, '').trim();
        if (wanted) {
            const cmd = all.get(wanted)
                || [...all.values()].find(c => c.name.startsWith(wanted))
                || [...all.values()].find(c => c.name.includes(wanted));
            if (!cmd) {
                const close = [...all.keys()].filter(n => n[0] === wanted[0]).slice(0, 8).map(n => `\`/${n}\``).join(' ');
                return interaction.editReply({ content: `❌ No command called \`/${wanted}\`.${close ? `\nDid you mean: ${close}` : ''}\nRun \`/help\` with no options to browse everything.` });
            }
            const g = findGroup(cmd.name);
            activeKey = g?.key ?? null;
            view = { embeds: [commandEmbed(cmd, g)], components: menus(groups, activeKey, cmd.name) };
        } else {
            view = { embeds: [overviewEmbed(groups, all.size)], components: menus(groups, null) };
        }

        const message = await interaction.editReply(view);

        const collector = message.createMessageComponentCollector({ time: 10 * 60 * 1000 });
        collector.on('collect', async i => {
            if (!i.customId.startsWith('help_')) return;
            try {
                if (i.customId === 'help_cat') {
                    const v = i.values[0];
                    if (v === '__overview') {
                        activeKey = null;
                        return i.update({ embeds: [overviewEmbed(groups, all.size)], components: menus(groups, null) });
                    }
                    activeKey = v;
                    const g = groups.find(x => x.key === v);
                    return i.update({ embeds: [categoryEmbed(g)], components: menus(groups, v) });
                }
                if (i.customId === 'help_cmd') {
                    const cmd = all.get(i.values[0]);
                    const g = findGroup(cmd.name);
                    activeKey = g?.key ?? activeKey;
                    return i.update({ embeds: [commandEmbed(cmd, g)], components: menus(groups, activeKey, cmd.name) });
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
