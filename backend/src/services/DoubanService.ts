import { AxiosHeaders, AxiosInstance } from "axios";
import { createAxiosInstance } from "../utils/axiosInstance";

interface DoubanSubject {
  id: string;
  title: string;
  rate: string;
  cover: string;
  url: string;
  is_new: boolean;
}

export class DoubanService {
  private baseUrl: string;
  private api: AxiosInstance;

  constructor() {
    this.baseUrl = "https://movie.douban.com/j";
    this.api = createAxiosInstance(
      this.baseUrl,
      AxiosHeaders.from({
        accept: "*/*",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
        "x-requested-with": "XMLHttpRequest",
        Referer: "https://movie.douban.com/",
      }),
      false,
      undefined,
      7000
    );
  }

  async getHotList(params: {
    type: string;
    tag: string;
    page_limit: string;
    page_start: string;
  }): Promise<{ data: DoubanSubject[] }> {
    const cookie = (process.env.DOUBAN_COOKIE || "").trim();
    const headers = cookie ? { Cookie: cookie } : undefined;
    let lastError: any;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await this.api.get("/search_subjects", {
          params,
          headers,
        });
        if (response.data && Array.isArray(response.data.subjects)) {
          return {
            data: response.data.subjects,
          };
        }
        return { data: [] };
      } catch (error: any) {
        lastError = error;
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 400));
        }
      }
    }

    console.error("Error fetching hot list:", lastError);
    throw lastError;
  }
}
