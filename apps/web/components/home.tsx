import Link from "next/link";
import { AgentChat } from "@/components/agent-chat";
import { AgentsStory } from "@/components/home/agents-story";
import { DealStory } from "@/components/home/deal-story";
import { OpenAccess } from "@/components/home/open-access";
import { NetworkScene, SmallNetwork } from "@/components/home/network-scene";
import { Facts, Problem, Questions, UseCases } from "@/components/home/parts";
import { SealScene } from "@/components/home/seal-scene";
import { SearchScene } from "@/components/home/search-scene";
import { HomeSection } from "@/components/home/section";
import { WebsiteStory } from "@/components/home/website-story";
import { PageContainer } from "@/components/page-container";
import { buttonVariants, LINE_LINK } from "@/components/ui/button";
import { DEAL_HOME_COPY, DEAL_HOME_FACTS, HOME_COPY, HOME_FACTS } from "@/lib/plain-language";

/** `deals` is whether this deployment takes price requests. The page promises only what is switched on. */
export function Home({ deals, compareEmail = false }: { deals: boolean; compareEmail?: boolean }) {
  const copy = deals ? DEAL_HOME_COPY : HOME_COPY;
  return (
    <main id="main">
      <PageContainer className="grid items-start gap-12 pt-4 pb-8 sm:pt-8 sm:pb-12 lg:grid-cols-2 lg:pt-4 lg:gap-12">
        {/* As tall as the picture without the line below it, so the words are level with the middle of the picture. */}
        <div className="lg:flex lg:min-h-128 lg:flex-col lg:justify-center">
          <h1 className="display text-figure">{copy.promise}</h1>
          <p className="mt-6 max-w-measure text-lead text-muted">{copy.detail}</p>
          <div className="mt-8 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Link href="/sites/new" className={buttonVariants()}>
              Make an agent from your website
            </Link>
            <a href={deals ? "#example" : "#how-it-works"} className={buttonVariants({ variant: "secondary" })}>
              {deals ? "See an example deal" : "See how it works"}
            </a>
          </div>
        </div>
        <NetworkScene />
      </PageContainer>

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
        title="From your website to your agent"
        lead="Review suggestions and add prices we could not find. Verify your domain before publishing."
      >
        <WebsiteStory />
      </HomeSection>

      <HomeSection
        id="search"
        title="Say what you need and what you can spend"
        lead="Find sellers and check their listed prices against your budget, before separately charged tax and fees."
      >
        <div className="mt-6 flex flex-wrap gap-2">
          <a href="/search" className={buttonVariants()}>
            Search with a budget
          </a>
          {compareEmail ? (
            <a href="/compare" className={buttonVariants({ variant: "secondary" })}>
              Compare email sending offers
            </a>
          ) : null}
        </div>
        <SearchScene />
      </HomeSection>

      <HomeSection
        id="agents-talk"
        title="Then agents talk to each other"
        lead="A buyer’s agent gets a signed quote it can check. Missing costs make the total an estimate."
      >
        <AgentsStory />
        <a href="/developers" className={`mt-4 ${LINE_LINK}`}>
          See the requests that agents send
        </a>
        <p className="mt-2">
          <Link href="/demo/deal" className={LINE_LINK}>
            Try an example price request as the buyer and the seller
          </Link>
        </p>
      </HomeSection>

      {deals ? (
        <HomeSection
          id="example"
          title="When a buyer asks for a better price"
          lead="Buyers can ask for a discount on eligible offers. You review requests outside your rules."
        >
          <DealStory />
        </HomeSection>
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

      <HomeSection
        id="agent-chat"
        split
        title="See it with real prices"
        lead={
          <>
            <p>Ask a seller’s own agent and get a signed quote with a price that the seller approved. That needs no key.</p>
            <p className="mt-3">To ask your own questions here, you need your own model key.</p>
            {/* Not a Link: see quotePath. */}
            <a href="/quote-desk" className={buttonVariants({ variant: "secondary", className: "mt-4" })}>
              Get a signed quote
            </a>
          </>
        }
      >
        <AgentChat />
      </HomeSection>

      <HomeSection id="trust" title={deals ? "You stay in control" : "Why the price can be trusted"}>
        <SealScene />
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
              Make your agent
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
