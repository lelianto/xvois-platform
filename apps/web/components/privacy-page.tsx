import type { ReactNode } from "react";
import { Page, Section } from "@/components/page-container";
import { TEXT_LINK } from "@/components/ui/button";

/** Change it together with the words below. */
const UPDATED = "28 December 2026";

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
  <a href="mailto:support@xvois.com" className={TEXT_LINK}>
    support@xvois.com
  </a>
);

/** Every sentence describes what the code does. When storage, a service or a period changes, this page changes with it. */
export function PrivacyPage({ deals }: { deals: boolean }) {
  return (
    <Page title="Privacy" lead="What XVOIS keeps about you, why, and for how long. XVOIS shows no ads and does not sell your data.">
      <p className="mt-4 text-center text-note text-muted">Last changed on {UPDATED}</p>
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
              "Search and Vois",
              "Your words can go to DeepSeek, to understand them, and to Tavily, to find websites. XVOIS does not store the conversation. Your browser keeps it in the open tab.",
            ],
            [
              "Your voice",
              "Usually your browser turns speech into text, and may use a service of its maker, such as Google or Apple. Where it cannot, the sound goes through XVOIS to Google. XVOIS does not store the sound.",
            ],
            [
              "Your own model key",
              "On the home page you can chat with a key of your own. The key and the chat go from your browser straight to the model service you pick, and never to XVOIS.",
            ],
            ["Reports about an agent", "Your words are kept for 180 days. Leave out personal details that XVOIS does not need."],
          ]}
        />
      </Section>
      <Section id="account" title="When you have an account" description="Accounts are for owners of websites.">
        <Facts
          items={[
            [
              "What is kept",
              "Your email address, your name if Google gives it, your passkeys, the kind of browser of each device, the assistants you connected, your websites with what you approved, and a list of what was done in your account.",
            ],
            [
              "For how long",
              "Until you delete the account on the Account page. That removes your email address, sign-ins, websites and their deals. The list of what was done stays under a random number. It can name your website, and has no email address.",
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
      <Section id="companies" title="Companies that help" description="They get only what their part needs.">
        <Facts
          items={[
            ["Google", "Servers and the database, in Singapore. Sign-in with Google, if you choose it. Voice, in the United States."],
            ["DeepSeek", "Understands what you write or say to Vois. It is a company in China."],
            ["Tavily", "Searches the web when no seller on XVOIS fits. It gets the search words."],
            ["Email service", "Delivers sign-in codes and news to owners. It gets their address and the email."],
          ]}
        />
      </Section>
      <Section id="rights" title="See, correct or delete your data">
        <p className="max-w-measure text-muted">
          Write to <Support />, also to delete a deal before its 90 days are over. Say which data you mean, and write from the address it
          belongs to if you can, so that nobody else gets it.
        </p>
      </Section>
    </Page>
  );
}
