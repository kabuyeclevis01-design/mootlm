import { AutoTokenizer, Tensor } from "@huggingface/transformers";
const tokenizer = await AutoTokenizer.from_pretrained("Xenova/all-MiniLM-L6-v2");
const { input_ids } = tokenizer("Hello world");
console.log(input_ids.location);
