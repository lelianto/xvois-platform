import Link from "next/link";
import { AgentChat } from "@/components/agent-chat";
import { AgentsStory } from "@/components/home/agents-story";
import { HomeCardReveal } from "@/components/home/card-reveal";
import revealStyles from "@/components/home/card-reveal.module.css";
import { NetworkScene, SmallNetwork } from "@/components/home/network-scene";
import { OpenAccess } from "@/components/home/open-access";
import { Facts, Problem, Questions, UseCases } from "@/components/home/parts";
import { SearchScene } from "@/components/home/search-scene";
import { HomeSection } from "@/components/home/section";
import { WebsiteStory } from "@/components/home/website-story";
import { PageContainer } from "@/components/page-container";
import { buttonVariants, LINE_LINK } from "@/components/ui/button";
import { BudgetSearchLink } from "@/components/vois";
import { DEAL_HOME_FACTS, HOME_COPY, HOME_FACTS } from "@/lib/plain-language";
import { BUYER_SETUP } from "@/lib/site-nav";
import { cn } from "@/lib/utils";

/** `deals` is whether this deployment takes price requests. The page promises only what is switched on. */
export function Home({ deals }: { deals: boolean }) {
  const copy = HOME_COPY;
  const secondaryAction = cn(buttonVariants({ variant: "secondary" }), "h-auto min-h-11 px-3 py-2 text-center whitespace-normal");
  return (
    <main id="main" className={revealStyles.cards}>
      <HomeCardReveal />
      <PageContainer className="grid items-center gap-8 pt-4 pb-8 sm:pt-8 sm:pb-16 lg:grid-cols-2 lg:gap-12 lg:pt-4">
        <div className="min-w-0 max-w-bar">
          <h1 className="display text-figure">{copy.promise}</h1>
          <p className="mt-6 max-w-measure text-lead text-muted">{copy.detail}</p>
          <div className="mt-8 grid gap-2 sm:grid-cols-2">
            <div className="grid sm:col-span-2">
              <BudgetSearchLink />
            </div>
            <Link href="/sites/new" className={secondaryAction}>
              Create a Seller Agent
            </Link>
            <Link href={BUYER_SETUP.href} className={secondaryAction}>
              Connect your own Buyer Agent
            </Link>
          </div>
        </div>
        <NetworkScene />
      </PageContainer>

      <HomeSection id="agent-roles" title="Who does each agent work for?">
        <dl className="mt-6 grid gap-6 sm:mt-8 sm:grid-cols-3">
          <div data-home-card>
            <dt className="font-semibold">Vois · XVOIS’s shopping assistant</dt>
            <dd className="mt-2 text-muted">
              Use it as a buyer to find sellers within your budget and compare offers. You can start without setting up an agent.
            </dd>
          </div>
          <div data-home-card>
            <dt className="font-semibold">Buyer Agent · Your own assistant</dt>
            <dd className="mt-2 text-muted">
              If you or your team run a buying assistant, you manage that agent. Connect it to XVOIS so it can find offers for the buyer,
              who reviews and approves the purchase.
            </dd>
          </div>
          <div data-home-card>
            <dt className="font-semibold">Seller Agent · The business’s agent</dt>
            <dd className="mt-2 text-muted">
              Verify your business domain to take ownership in XVOIS. Approve the offers and publish the Seller Agent so it can answer on
              behalf of your business.
            </dd>
          </div>
        </dl>
      </HomeSection>

      <HomeSection
        id="problem"
        band
        title="An agent that only reads your page has to guess"
        lead="Prices on a page are written for people. An AI agent can miss the number of users, the tax or yesterday’s change."
      >
        <Problem />
      </HomeSection>

      <HomeSection
        id="how-it-works"
        title="From your business website to your Seller Agent"
        lead="XVOIS reads your public pages. Review suggestions and add prices we could not find. Verify your domain before publishing."
      >
        <WebsiteStory />
      </HomeSection>

      <HomeSection
        id="search"
        title="Say what you need and what you can spend"
        lead="Find sellers and check their listed prices against your budget, before separately charged tax and fees."
      >
        <SearchScene />
      </HomeSection>

      <HomeSection
        id="agents-talk"
        title="How XVOIS connects buyers and sellers"
        lead="Vois or a connected Buyer Agent asks for an offer. The Seller Agent can return a signed quote that XVOIS verifies. Missing costs make the total an estimate. For connected checkouts, the buyer reviews the quote and pays the seller."
      >
        <AgentsStory />
        <a href="/developers" className={`mt-4 ${LINE_LINK}`}>
          See the requests that agents send
        </a>
      </HomeSection>

      {deals ? (
        <HomeSection
          id="price-requests"
          title="When a buyer asks for a better price"
          lead="Buyers can ask for a discount on eligible offers. You review requests outside your rules."
        />
      ) : null}

      <HomeSection
        id="open-access"
        band
        centered
        title="One agent, open to everyone"
        lead="You approve your listed prices. The same offer and terms use the same listed price."
      >
        <OpenAccess />
      </HomeSection>

      <HomeSection id="agent-chat" split title="Ask the XVOIS agent" lead="Connect your own model key to ask questions.">
        <AgentChat />
      </HomeSection>

      <HomeSection id="trust" title={deals ? "You stay in control" : "Why the price can be trusted"}>
        <Facts items={deals ? DEAL_HOME_FACTS : HOME_FACTS} />
      </HomeSection>

      <HomeSection id="where-it-fits" title="Where it fits" lead="It works best where a price is fixed and can be written down.">
        <UseCases />
      </HomeSection>

      <HomeSection id="questions" split title="Questions">
        <Questions />
      </HomeSection>

      <div className="pb-8 sm:pb-12">
        <HomeSection
          id="start"
          centered
          title="Start with the pages you already have"
          lead="Enter your website address and see what an agent can read. Nothing is published until you approve it."
        >
          <div className="mt-8 flex justify-center">
            <Link href="/sites/new" className={buttonVariants()}>
              Set up your Seller Agent
            </Link>
          </div>
          <div className="mt-12">
            <SmallNetwork />
          </div>
        </HomeSection>
      </div>
    </main>
  );
}
