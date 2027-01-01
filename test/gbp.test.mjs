import { test } from "node:test"; import assert from "node:assert";
import { makeClient, summarizeReviews } from "../src/gbp.mjs";
test("listReviews paginates + summary", async () => {
  let calls=0;
  const fake=async(url)=>{calls++;const page=calls===1
    ?{reviews:[{starRating:"FIVE",reviewReply:{comment:"thanks"}},{starRating:"ONE"}],nextPageToken:"x"}
    :{reviews:[{starRating:"FOUR"}]};
    return {ok:true,text:async()=>JSON.stringify(page)};};
  const c=makeClient("t",fake);
  const r=await c.listReviews("accounts/1/locations/2");
  assert.equal(r.length,3); assert.deepEqual(summarizeReviews(r),
    {total:3,averageRating:3.33,unreplied:2,lowStarUnreplied:1});
});
test("reply uses PUT v4 endpoint", async () => {
  let seen; const fake=async(url,opt)=>{seen={url,method:opt.method,body:opt.body};
    return {ok:true,text:async()=>'{"comment":"hi"}'};};
  await makeClient("t",fake).replyReview("accounts/1/locations/2","r9","hi");
  assert.equal(seen.method,"PUT");
  assert.match(seen.url,/mybusiness\.googleapis\.com\/v4\/accounts\/1\/locations\/2\/reviews\/r9\/reply/);
});
import { compactReview, replyGuardrails } from "../src/gbp.mjs";
test("compactReview + guardrails",()=>{
  const c=compactReview({name:"accounts/1/locations/2/reviews/r1",starRating:"FIVE",reviewer:{displayName:"Niketan"},comment:"Great"});
  assert.equal(c.review_id,"r1"); assert.equal(c.stars,5); assert.equal(c.replied,false);
  assert.deepEqual(replyGuardrails("Thank you so much!"),[]);
  assert.ok(replyGuardrails("visit www.example.com").includes("link"));
  assert.ok(replyGuardrails("call 9876543210").includes("phone"));
});
import { demoClient, demoReviews } from "../src/mock.mjs";
import { weeklyReport } from "../src/report.mjs";
test("demo mode works without Google + weekly report", async () => {
  const c = demoClient();
  const reviews = await c.listReviews();
  assert.equal(reviews.length, demoReviews.length);
  const r = weeklyReport({ label: "Demo Café", reviews, performance: await c.performance(), keywords: await c.searchKeywords() });
  assert.equal(r.summary.total, 7); assert.equal(r.summary.unreplied, 5);
  assert.equal(r.new_reviews.count, 5); // last 7 days
  assert.match(r.text, /weekly Google profile report/);
  assert.doesNotMatch(r.text, /whatsapp/i);
  assert.equal(r.needs_reply[0].stars, 2); // low-star first
});
