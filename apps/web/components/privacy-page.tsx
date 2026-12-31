import type { ReactNode } from "react";
import { GuidePage, GuideSection as Section } from "@/components/guide-page";
import { TEXT_LINK } from "@/components/ui/button";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/site-nav";

/** Change it together with the words below. */
const UPDATED = "31 December 2026";

function Facts({ items }: { items: ReadonlyArray<readonly [string, ReactNode]> }) {
  return (
    <dl className="max-w-measure space-y-6">
      {items.map(([name, text]) => (
        <div key={name}>
          <dt className="font-medium">{name}</dt>
          <dd className="mt-1 text-muted">{text}</dd>
        </div>
      ))}
    </dl>
  );
}

const Support = () => (
  <a href={SUPPORT_MAILTO} className={TEXT_LINK}>
    {SUPPORT_EMAIL}
  </a>
);

/** Every sentence describes what the code does. When storage, a service or a period changes, this page changes with it. */
export function PrivacyPage({ deals }: { deals: boolean }) {
  return (
    <GuidePage
      title="Privacy"
      lead="What XVOIS keeps about you, why, and for how long. XVOIS shows no ads and does not sell your data."
      contents={[
        ...(deals ? [["deals", "Price requests"] as const] : []),
        ["asking", "Search and chat"],
        ["buying", "Purchases"],
        ["account", "Accounts"],
        ["everybody", "Visits"],
        ["companies", "Service providers"],
        ["rights", "Data requests"],
      ]}
      summaryTitle="At a glance"
      summary={
        <>
          <p>
            Search or ask questions without an account. The details below explain what your browser and the services involved in a feature
            may receive.
          </p>
          <a className={TEXT_LINK} href="#rights">
            See, correct or delete your data
          </a>
          <p className="text-note text-muted">Last changed on {UPDATED}</p>
        </>
      }
    >
      {deals ? (
        <Section id="deals" title="When you ask a seller for a price" description="You can see a price before you say who you are.">
          <Facts
            items={[
              [
                "What is kept",
                "Your email address or phone number, your name and message if you give them, the terms and prices of the deal, and what you and the seller decided.",
              ],
              [
                "Who gets it",
                "The seller you ask, to answer you. XVOIS stores it for the seller. The emails that XVOIS sends about a deal hold neither your contact nor your message.",
              ],
              [
                "Your link",
                "Anybody who has the link to your deal can open it and agree to its price. Share it only with people who may do that.",
              ],
              [
                "For how long",
                "90 days after your request, or until the seller removes its website from XVOIS. A seller may keep its own copy, under its own rules.",
              ],
              ["Payment", "You pay the seller on its own payment page. XVOIS never sees your card."],
            ]}
          />
        </Section>
      ) : null}
      <Section id="asking" title="When you search or ask" description="You need no account for this.">
        <Facts
          items={[
            [
              "Questions to a seller's agent",
              "XVOIS answers from what the seller approved and does not store your question. The seller sees only how many questions came in. If a language model helps to find the answer, it gets your question.",
            ],
            [
              "Chat with Vois",
              "Vois uses your messages to find sellers and compare their listed prices. When those services are enabled, DeepSeek can help match sellers, and Parallel or Tavily can search the public web. Your browser keeps the conversation in the open tab and the latest search and budget in the history entry for that page.",
            ],
            [
              "Your voice",
              "Vois uses your browser’s speech recognition, which may send audio to its speech service. Some seller agents also let you record a voice question. When you send that recording, XVOIS passes the audio to Google Cloud to get a spoken reply.",
            ],
            [
              "Your own model key",
              "On the home page you can chat with a key of your own. The key and the chat go from your browser straight to the model service you pick, and never to XVOIS.",
            ],
            ["Reports about an agent", "Your words are kept for 180 days. Leave out personal details that XVOIS does not need."],
          ]}
        />
      </Section>
      <Section id="buying" title="When you authorize a purchase" description="You pay the seller on its own site.">
        <Facts
          items={[
            [
              "What is kept",
              "If you are signed in: a random account number, the seller, the offer, the price, the assistant that asked, the times, and the seller’s checkout and order numbers. If you continue as a guest, XVOIS keeps no purchase record linked to you.",
            ],
            ["Who gets it", "The seller gets the item and the number of the quote. XVOIS does not send it your name or email address."],
            [
              "For how long",
              "The record is proof of what you authorized and has no fixed end date. When you delete your account, your account number is removed from it. The seller keeps its own record of your order.",
            ],
            ["Payment", "XVOIS never sees your card."],
          ]}
        />
      </Section>
      <Section
        id="account"
        title="When you have an account"
        description="Owners need one for their websites. Buyers can use one to link their purchases."
      >
        <Facts
          items={[
            [
              "What is kept",
              "Your email address, your name if Google gives it, your passkeys, the kind of browser of each device, the assistants you connected, your websites with what you approved, and a list of what was done in your account.",
            ],
            [
              "For how long",
              "Until you delete the account on the Account page. That removes your email address, sign-ins, websites and their deals, and unlinks your purchases. The list of what was done stays under a random number. It can name your website, and has no email address.",
            ],
            ["Emails", "Sign-in codes, and news about your agent and its deals. No marketing."],
          ]}
        />
      </Section>
      <Section id="everybody" title="On every visit">
        <Facts
          items={[
            [
              "Server logs",
              "Google Cloud records each request for 30 days: your IP address, your browser, the time and the full address of the page, which can hold the words of a search. They help to find faults and stop abuse.",
            ],
            ["Limits", "To stop abuse, XVOIS counts requests by a scrambled form of your IP address. The counts go after a day or two."],
            ["Cookies", "Only what a feature needs, such as staying signed in. There are no cookies for ads or for following you."],
            ["Copies", "The database keeps earlier versions for 7 days, to repair mistakes. Deleted data is gone from them after that."],
          ]}
        />
      </Section>
      <Section
        id="companies"
        title="Companies that help"
        description="They get only what their part needs. Some of them work outside your country."
      >
        <Facts
          items={[
            ["Google", "Servers and the database, in Singapore. Sign-in with Google, if you choose it. Voice, in the United States."],
            [
              "DeepSeek",
              "Can help match your request with sellers and find answers in public website content. It is a company in China and says it stores data there.",
            ],
            [
              "Parallel and Tavily",
              "Can receive your search words to find public websites when web search is enabled. Both are companies in the United States.",
            ],
            [
              "Email service",
              "Delivers sign-in codes and news to owners. It gets their address and the email, and sends it through Amazon servers in Australia.",
            ],
          ]}
        />
      </Section>
      <Section id="rights" title="See, correct or delete your data">
        <p className="max-w-measure text-muted">
          Write to <Support /> and say which data you mean. If you can, write from the address associated with the data.
          {deals ? " You can also ask us to delete a deal before the end of its 90-day retention period." : ""}
        </p>
      </Section>
    </GuidePage>
  );
}
