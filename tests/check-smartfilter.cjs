// Manual smoke test. One real request, synthetic speech only.
const fs = require("node:fs");
const {review} = require("../functions/smartfilter");
const key = fs.readFileSync(__dirname + "/../.secrets/smartfilter.txt","utf8").trim();
const captions = ["God forgets us.", "He loves us."];
const raw = Buffer.from(JSON.stringify({
  reviewer:process.argv[2] || "flash", source:"ربنا عمره ما بينسانا. هو بيحبنا.", translation:captions.join(" "), captions
}));
const start = Date.now();
review(raw,key,{
  status(code) { process.exitCode = 1; return this; },
  json(result) {
    if (!result.patches) return console.error("Review unavailable:",result.code,result.upstream,Date.now()-start,"ms");
    console.log("Review completed in",Date.now()-start,"ms");
    for (const {id,original,replacement} of result.patches) {
      captions[id] = captions[id].replace(original,()=>replacement);
    }
    console.log("Displayed:", captions.join(" ").replaceAll(key,"[redacted]"));
    console.log("Expected meaning: God never forgets us. He loves us.");
  }
},async (...args)=>{
  try {
    const response = await fetch(...args);
    console.log("Google HTTP",response.status);
    return response;
  } catch (error) {
    console.error("Connection failed:",error.cause?.code || error.name);
    throw error;
  }
});
