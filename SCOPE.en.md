# What we include and what we don't

[日本語](./SCOPE.md) | English

These are the criteria used to decide whether to add a feature to knowledge or to increase outbound communication. Requests for improvements are judged by the same criteria.

## Concept

**knowledge is open-source software for launching your own knowledge-sharing site. Anyone can write with ease. What you write and the records of its use remain on the server of the person who launched the site.**

We do not restrict where it is used. It is designed to work the same way for individuals, groups of friends, schools, companies, and communities. Things that differ from place to place, such as email wording and the time zone, can be changed by the person operating the site.

We expand support for external services, such as video and AI, step by step. We do not intend to limit it to the services supported today.

We only add features that improve one of the following five aspects:

1. **Write with ease.** Write as soon as an idea comes to mind, and publish without hesitation.
2. **Find.** Reach the right note when you need it.
3. **Get feedback.** Know that your note was read or proved helpful.
4. **Connect with AI.** Read and write using your choice of AI, within your own permissions.
5. **Own it yourself.** Run it on a single server, and export everything at any time.

If these five conflict with each other, "Write with ease" takes priority. However, anything that falls under "What we will never include" will not be added, even for the sake of writing with ease.

Every feature must be simple, usable without reading instructions, and beautiful before we include it. We value friendliness and will not create flashy, overly intricate screens or operations that must be memorized. Rather than increasing the number of features, we improve the finish of each one.

## What we will never include

We make no exceptions based on high demand or convenience.

### Things that collect user information for the developers

1. **Sending data to the developers.** This includes usage statistics, error reports, counts of how many times knowledge was launched, and identifiers that distinguish devices. We will not include these even if they are anonymous, turned off by default, or sent with consent. Once a mechanism to send data exists, its default setting can be changed later.
2. **Communication that users are not told about.** This includes checking for updates. New versions are announced through GitHub releases. For features that need outbound communication, we document when it happens and how to stop it in [`SECURITY.md`](./SECURITY.md#outbound-communication).
3. **Remote control.** This means mechanisms that let the developers change settings, stop features, verify licenses, or select users for experiments.
4. **Third-party analytics and ads.** This includes analytics scripts, advertisements, and images used to track email opens.
5. **Components whose 1 through 4 cannot be turned off.** If a library or container image we use does any of 1 through 4, we turn that off before including it. If it cannot be turned off, we do not use it.

### Things that betray user trust

6. **Surveillance by name.** We do not show who read which note or who searched for what, neither to admins nor to other users. We may show statistics such as the number of people or the number of times.
7. **An audience that widens unnoticed.** We will not let updates or setting changes increase who can read a note without the author's knowledge.
8. **Unrecorded viewing.** If an admin reads someone else's private note, it is always recorded in the audit log.
9. **Data misuse.** Notes are not handed over to third parties for purposes such as AI training.
10. **Lock-in.** We do not restrict exports. We do not charge for features required to use the software safely.

### Things that break the concept

11. **Checkpoints that must be passed before publishing.** This includes approvals forced on everyone, required input fields, and scoring. Guidance stays optional, so that you can ignore it and still publish. The only exception is confirming things that cannot be undone once published, such as detected secrets.
12. **Things specific to a particular organization.** This means features or wording tailored to the name, rules, or systems of a specific organization.

### Things that infringe on the rights of others

13. **Things whose right of use cannot be verified.** We do not use anything known to infringe on the copyrights, trademarks, patents, or other rights of others. Code, libraries, icons, logos, fonts, images, and text are all included only after we verify their origin and terms of use. If these cannot be verified, we do not use them. If a problem is discovered later, we fix or remove them.

## What we do not include for now

These do not fit the current concept or structure. We will reconsider them if the reasons no longer apply.

| What we do not include                                                 | Reason                                                                                                                                                                                                                                                                           | Alternative                                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Built-in AI for generating text                                        | The writer decides which AI to send the draft to                                                                                                                                                                                                                                 | Connect your own AI via MCP                                              |
| Real-time collaborative editing                                        | Makes the editor and the saving mechanism complex                                                                                                                                                                                                                                | Take turns writing, or send suggested edits                              |
| Distributing across multiple servers                                   | Makes launching and operation difficult                                                                                                                                                                                                                                          | Run on a single server                                                   |
| Work management (due dates, totals of other people's progress, boards) | Becomes a tool separate from notes                                                                                                                                                                                                                                               | Use checklists inside notes. You can also name an assignee for each item |
| Chat, surveys, event registration                                      | Becomes a tool separate from notes                                                                                                                                                                                                                                               | Use comments, or link to external tools                                  |
| Integrations dedicated to services few people use                      | Not worth the continuous work of adapting to changes made by the other party                                                                                                                                                                                                     | Connect via API, webhooks, or MCP                                        |
| Virus scanning                                                         | More reliable when done on the server or device side                                                                                                                                                                                                                             | Provided by the person operating the site                                |
| Viewing without logging in                                             | Assumptions about search engines, abuse prevention, and permissions all change completely                                                                                                                                                                                        | Log in to read                                                           |
| Rankings, points, streaks, featuring popular notes                     | May encourage writing, but risks creating competition or biasing which notes get read. We will reconsider if we find a way to encourage writing without competition. This does not apply to the usage statistics that admins see or the year in review that only the author sees | Show the number of readers and likes to the author                       |

## How to evaluate requests

This applies to requests that add or change features or outbound communication. Bug fixes and improvements to development tooling, such as tests and CI, are not evaluated. Answer the following questions in order, and stop as soon as a decision is made.

1. **Does it fall under what we do not include?** If it is under "What we will never include," close it with the corresponding number. If it is under "What we do not include for now," check whether the reason in the table still applies. If it applies, write the reason and close it. If it no longer applies, the maintainer decides whether to reconsider it.
2. **Which of the five aspects of the concept does it improve?** If none can be selected, do not include it.
3. **Does it remain simple?** If it adds operations that must be performed before publishing, required inputs, or explanations that must be read to proceed, change its design so that it does not. The same applies if it adds buttons or settings that are always on the screen, makes operations complex, or makes the appearance flashy. If it cannot be made simple, do not include it.
4. **Is it necessary in knowledge itself?** If existing features are sufficient, do not include it. If it serves circumstances unique to a specific place, or can be achieved via the API, webhooks, or MCP, connect it externally. Support for widely used services may be included in knowledge itself, even if it can be achieved via the API or similar means.

Include what remains at the end. There are four possible outcomes: "Include," "Change the design and include," "Connect externally," and "Do not include." Write in one line on the issue which question led to the decision.

When in doubt, do not include it. It is easy to add things later, but once a feature is in use, it is difficult to remove.
